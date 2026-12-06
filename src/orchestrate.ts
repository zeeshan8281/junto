// Lead + specialists orchestration.
//
// The lead agent gets the task plus the shared-memory digest. It can delegate
// subtasks to the other agents by emitting structured lines; the orchestrator
// runs those headlessly IN PARALLEL, feeds results back to the lead, and the
// lead synthesizes. Durable facts the team emits are written to shared memory.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTS, loadConfig, runHeadless, type AgentRunResult } from "./agents.js";
import { RUNS_DIR, ensureHome, logRunEvent, memoryDigest, remember } from "./memory.js";

export interface Delegation {
  agent: string;
  task: string;
}

export interface OrchestrateResult {
  runId: string;
  task: string;
  lead: string;
  leadPlan: string;
  delegations: { spec: Delegation; result: AgentRunResult }[];
  synthesis: string;
  facts: string[];
  runFile: string;
  ok: boolean;
}

const DELEGATE_RE = /^DELEGATE\s+(\{.*\})\s*$/gm;
const MEMORY_RE = /^MEMORY\s+(\{.*\})\s*$/gm;

export function parseDelegations(text: string, validAgents: string[], lead: string, max: number): Delegation[] {
  const out: Delegation[] = [];
  for (const m of text.matchAll(DELEGATE_RE)) {
    try {
      const parsed = JSON.parse(m[1]!) as { agent?: string; task?: string };
      const agent = String(parsed.agent ?? "").toLowerCase().replace(/^@/, "");
      const task = String(parsed.task ?? "").trim();
      if (!task || !validAgents.includes(agent) || agent === lead) continue;
      if (out.some((d) => d.agent === agent && d.task === task)) continue;
      out.push({ agent, task });
      if (out.length >= max) break;
    } catch { /* malformed line — ignored, lead sees nothing crash */ }
  }
  return out;
}

export function parseMemoryWrites(text: string): string[] {
  const facts: string[] = [];
  for (const m of text.matchAll(MEMORY_RE)) {
    try {
      const parsed = JSON.parse(m[1]!) as { fact?: string };
      const fact = String(parsed.fact ?? "").replace(/\s+/g, " ").trim();
      if (fact && fact.length < 500) facts.push(fact);
    } catch { /* ignore */ }
  }
  return facts;
}

function stripControlLines(text: string): string {
  return text
    .split("\n")
    .filter((l) => !/^DELEGATE\s+\{/.test(l) && !/^MEMORY\s+\{/.test(l))
    .join("\n")
    .trim();
}

export function leadPrompt(task: string, memory: string, others: string[]): string {
  return `You are the LEAD of a cross-functional AI team working for one founder. You are the only agent the founder talks to.

SPECIALISTS you can delegate to (each is a fully-authenticated agent CLI on this machine):
${others.map((a) => `- ${a} (${AGENTS[a]?.label ?? a})`).join("\n")}

Strengths as a rough guide — claude: product judgment, writing, design/copy, careful reasoning. codex: implementation, refactoring, tests, mechanical code work. gemini: broad research, alternatives, critique, large-context comparison.

SHARED TEAM MEMORY (durable across all runs, all agents read and write it):
<shared-memory>
${memory}
</shared-memory>

RULES:
1. Do as much of the work yourself as you well can. Delegate only chunks genuinely better suited to another agent or independent parallel work.
2. To delegate, emit one line per subtask, EXACTLY this format on its own line:
DELEGATE {"agent":"codex","task":"the self-contained subtask, with all needed context"}
3. Maximum 3 delegations. Never delegate to yourself. Delegates cannot re-delegate — make each subtask self-contained.
4. After your delegations are executed, you will receive their outputs and write the final answer for the founder.
5. If something is worth the whole team remembering permanently (a decision, preference, key fact — not chit-chat), emit:
MEMORY {"fact":"..."}
6. Never invent tool results. If you need files read, either read them yourself or delegate.

FOUNDER'S TASK:
${task}`;
}

export function delegatePrompt(agent: string, task: string, memory: string): string {
  return `You are ${agent}, a specialist on a cross-functional AI team. The lead agent delegated this subtask to you. Do it well and report back concisely: results, and honestly state anything you could not verify or did not do.

SHARED TEAM MEMORY (for context):
<shared-memory>
${memory}
</shared-memory>

If you produce a durable fact the whole team should remember, emit a line:
MEMORY {"fact":"..."}

YOUR SUBTASK:
${task}`;
}

export function synthesisPrompt(task: string, leadPlan: string, results: { spec: Delegation; result: AgentRunResult }[], memory: string): string {
  const sections = results
    .map(({ spec, result }) => {
      const body = result.ok ? result.output : `FAILED: ${result.error ?? "unknown error"}${result.output ? `\nPartial output:\n${result.output.slice(0, 1500)}` : ""}`;
      return `## ${spec.agent} — subtask: ${spec.task}\n${body}`;
    })
    .join("\n\n");
  return `You are the LEAD of a cross-functional AI team. Earlier you received this task from the founder and planned/delegated as follows.

SHARED TEAM MEMORY (for context):
<shared-memory>
${memory}
</shared-memory>

FOUNDER'S TASK:
${task}

YOUR EARLIER RESPONSE:
${leadPlan}

DELEGATION RESULTS:
${sections || "(no delegations were executed)"}

Now write the FINAL answer for the founder. Requirements:
- Synthesize everything into one coherent response; do not just concatenate.
- Plainly state what each specialist contributed, what failed or was skipped, and what remains unverified. Never paper over a failed delegation.
- If you did not delegate and the results above are empty, just deliver your own complete answer.
- If durable facts emerged, emit MEMORY {"fact":"..."} lines.
- Style: direct, concise, no fluff.`;
}


async function withHeartbeat<T>(label: string, work: Promise<T>, say: (line: string) => void): Promise<T> {
  const started = Date.now();
  const timer = setInterval(() => {
    say(`${label} ${Math.round((Date.now() - started) / 1000)}s elapsed…`);
  }, 10_000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

export async function orchestrate(task: string, cwd: string, opts?: { lead?: string; stream?: (line: string) => void }): Promise<OrchestrateResult> {
  ensureHome();
  const config = loadConfig();
  const lead = opts?.lead ?? config.lead;
  const say = opts?.stream ?? (() => {});
  const others = config.enabled.filter((a) => a !== lead && AGENTS[a]);
  const memory = memoryDigest();
  const runId = new Date().toISOString().replace(/[:.]/g, "-");

  say(`[lead:${lead}] thinking…`);
  const planRes = await withHeartbeat(`[lead:${lead}] thinking…`, runHeadless(lead, leadPrompt(task, memory, others), { cwd, timeoutMs: config.timeoutMs, extraArgs: config.extraArgs[lead] }), say);
  if (!planRes.ok) {
    const runFile = writeRun(runId, task, lead, "", [], `Lead agent failed: ${planRes.error}`, [], cwd);
    return { runId, task, lead, leadPlan: "", delegations: [], synthesis: `Lead agent (${lead}) failed: ${planRes.error ?? "no output"}`, facts: [], runFile, ok: false };
  }

  const leadPlan = planRes.output;
  const delegations = parseDelegations(leadPlan, config.enabled.filter((a) => AGENTS[a]), lead, config.maxDelegations);

  const results: { spec: Delegation; result: AgentRunResult }[] = [];
  if (delegations.length > 0) {
    say(`[orchestrator] delegating to: ${delegations.map((d) => d.agent).join(", ")}`);
    const settled = await Promise.all(
      delegations.map(async (spec) => {
        say(`[${spec.agent}] working…`);
        const result = await withHeartbeat(`[${spec.agent}] working…`, runHeadless(spec.agent, delegatePrompt(spec.agent, spec.task, memory), {
          cwd,
          timeoutMs: config.timeoutMs,
          extraArgs: config.extraArgs[spec.agent],
        }), say);
        say(`[${spec.agent}] ${result.ok ? `done in ${Math.round(result.durationMs / 1000)}s` : `failed: ${result.error}`}`);
        return { spec, result };
      }),
    );
    results.push(...settled);
  } else {
    say("[orchestrator] lead chose to answer directly (no delegations)");
  }

  // Facts emitted by specialists are captured regardless of what the lead does next.
  const specialistFacts = results.filter((r) => r.result.ok).flatMap((r) => parseMemoryWrites(r.result.output));

  say(`[lead:${lead}] synthesizing…`);
  const synthRes = await withHeartbeat(`[lead:${lead}] synthesizing…`, runHeadless(lead, synthesisPrompt(task, stripControlLines(leadPlan), results, memory), {
    cwd,
    timeoutMs: config.timeoutMs,
    extraArgs: config.extraArgs[lead],
  }), say);
  const synthesis = synthRes.ok ? synthRes.output : `(synthesis failed: ${synthRes.error})\n\nRaw delegation outputs are in the run file.`;

  const facts = [
    ...parseMemoryWrites(leadPlan),
    ...specialistFacts,
    ...(synthRes.ok ? parseMemoryWrites(synthRes.output) : []),
  ];
  const seen = new Set<string>();
  for (const fact of facts) {
    if (seen.has(fact)) continue;
    seen.add(fact);
    const credited =
      specialistFacts.includes(fact) && !parseMemoryWrites(leadPlan).includes(fact)
        ? (results.find((r) => parseMemoryWrites(r.result.output).includes(fact))?.spec.agent ?? lead)
        : lead;
    remember(fact, "fact", credited);
  }

  const finalText = stripControlLines(synthesis);
  const anyDelegationFailed = results.some((r) => !r.result.ok);
  const ok = synthRes.ok && !anyDelegationFailed;
  const honestFinal = anyDelegationFailed
    ? `${finalText}\n\n---\n*Partial run: ${results.filter((r) => !r.result.ok).map((r) => r.spec.agent).join(", ")} failed — treat anything depending on their output as unverified.*`
    : finalText;
  const runFile = writeRun(runId, task, lead, leadPlan, results, honestFinal, facts, cwd);
  logRunEvent(`run ${runId}: ${task.slice(0, 120)} — ${results.length} delegations, lead ${lead}${ok ? "" : ", PARTIAL/FAILED"}`);
  return { runId, task, lead, leadPlan, delegations: results, synthesis: honestFinal, facts, runFile, ok };
}

function writeRun(
  runId: string,
  task: string,
  lead: string,
  leadPlan: string,
  results: { spec: Delegation; result: AgentRunResult }[],
  synthesis: string,
  facts: string[],
  cwd: string,
): string {
  const file = join(RUNS_DIR, `${runId}.md`);
  const parts = [
    `# Agency run ${runId}`,
    ``,
    `- task: ${task}`,
    `- lead: ${lead}`,
    `- cwd: ${cwd}`,
    `- agents: ${results.map((r) => `${r.spec.agent}(${r.result.ok ? "ok" : "failed"})`).join(", ") || "none"}`,
    ``,
    `## Final synthesis`,
    ``,
    synthesis || "(none)",
    ``,
    `## Lead plan`,
    ``,
    leadPlan || "(none)",
  ];
  for (const { spec, result } of results) {
    parts.push(``, `## Delegation: ${spec.agent}`, ``, `subtask: ${spec.task}`, ``, result.ok ? result.output : `FAILED: ${result.error}\n${result.output}`);
  }
  if (facts.length) parts.push(``, `## Facts written to shared memory`, ``, ...facts.map((f) => `- ${f}`));
  writeFileSync(file, parts.join("\n") + "\n");
  return file;
}
