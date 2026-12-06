#!/usr/bin/env node
// agency — one CLI for your cross-functional AI team.
// Connect once (each CLI's own login), share one memory, delegate once — never
// go to each tool one after another again.

import { existsSync, readdirSync } from "node:fs";
import { AGENTS, CONFIG_FILE, doctorAgent, loadConfig, resolveBin } from "./agents.js";
import { AGENCY_HOME, RUNS_DIR, ensureHome, listMemory, memoryDigest, recall, remember } from "./memory.js";
import { orchestrate } from "./orchestrate.js";
import { marked } from "marked";
import { markedTerminal } from "marked-terminal";

// Render agent markdown properly instead of dumping raw ** and ## at the founder.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
marked.use(markedTerminal({ reflowText: false, width: Math.min(process.stdout.columns || 100, 110) }) as any);
function renderMd(text: string): string {
  try {
    return String(marked.parse(text)).trimEnd();
  } catch {
    return text;
  }
}

const BOLD = (s: string) => `\x1b[1m${s}\x1b[0m`;
const DIM = (s: string) => `\x1b[2m${s}\x1b[0m`;
const GREEN = (s: string) => `\x1b[32m${s}\x1b[0m`;
const RED = (s: string) => `\x1b[31m${s}\x1b[0m`;
const CYAN = (s: string) => `\x1b[36m${s}\x1b[0m`;

const HELP = `${BOLD("junto")} — one CLI for your cross-functional AI team (claude · codex · gemini)

${BOLD("Usage")}
  junto run <task>            Give the team one task. The lead agent plans, delegates
                               to specialists in parallel, and synthesizes. Use --lead <agent>.
  junto doctor                Really verify each connected account with a live headless call.
  junto agents                List agents, binaries and config status.
  junto memory                Print shared memory.
  junto memory add <fact>     Write a durable fact/preference/decision to shared memory.
  junto memory recall <query> Search shared memory.
  junto runs                  List past runs (full logs in ~/.agency/runs).
  junto config                Show config path and current settings.

${BOLD("How it works")}
  - Accounts: uses the claude/codex/agy CLIs already logged in on this machine.
    No tokens ever pass through agency itself.
  - Memory: ~/.agency/memory/MEMORY.md is injected into every agent call;
    agents write durable facts back after each run.
  - Teamwork: the lead (default: claude) emits structured delegations;
    the orchestrator executes them headlessly in parallel and returns
    results to the lead for synthesis. You only talk to the team once.

  Config: ${CONFIG_FILE}
  Home:   ${AGENCY_HOME}`;

async function main(): Promise<void> {
  ensureHome();
  const [cmd, ...rest] = process.argv.slice(2);

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(HELP);
    return;
  }

  if (cmd === "doctor") {
    console.log(BOLD("Verifying connected accounts with real headless calls…"));
    const checks = loadConfig().enabled.map(async (id) => {
      const spec = AGENTS[id];
      if (!spec) return { id, line: RED(`✗ ${id}: unknown agent in config`) };
      const bin = resolveBin(spec);
      if (!bin) return { id, line: RED(`✗ ${spec.label}: binary not found`) };
      process.stdout.write(DIM(`  ${spec.label}: calling…\n`));
      const res = await doctorAgent(id, process.cwd());
      if (res.ok) return { id, line: GREEN(`✓ ${spec.label}: authenticated and responding (${Math.round(res.durationMs / 1000)}s)`) };
      return { id, line: RED(`✗ ${spec.label}: ${res.error}`) };
    });
    const results = await Promise.all(checks);
    for (const r of results) console.log(r.line);
    const failed = results.filter((r) => r.line.includes("✗"));
    console.log(failed.length ? RED(`\n${failed.length} agent(s) unavailable — fix their CLI login first.`) : GREEN("\nAll connected agents responding. Team is ready."));
    process.exitCode = failed.length ? 1 : 0;
    return;
  }

  if (cmd === "agents") {
    const config = loadConfig();
    for (const spec of Object.values(AGENTS)) {
      const bin = resolveBin(spec);
      const enabled = config.enabled.includes(spec.id);
      const isLead = config.lead === spec.id;
      console.log(
        `${enabled ? GREEN("●") : DIM("○")} ${BOLD(spec.id)} ${DIM(`(${spec.label})`)} — ${bin ?? RED("not found")}${isLead ? CYAN(" ← lead") : ""}${enabled ? "" : DIM(" [disabled]")}`,
      );
    }
    return;
  }

  if (cmd === "memory") {
    const [sub, ...args] = rest;
    if (!sub) {
      console.log(listMemory());
      return;
    }
    if (sub === "add") {
      const fact = args.join(" ").trim();
      if (!fact) {
        console.error("usage: junto memory add <fact>");
        process.exitCode = 1;
        return;
      }
      remember(fact, "fact", "founder");
      console.log(GREEN("Remembered. Every agent will know this from now on."));
      return;
    }
    if (sub === "recall") {
      const hits = recall(args.join(" "));
      console.log(hits.length ? hits.map((h) => `- ${h}`).join("\n") : DIM("(no matching memories)"));
      return;
    }
    if (sub === "digest") {
      console.log(memoryDigest());
      return;
    }
    console.error(`unknown memory subcommand: ${sub}`);
    process.exitCode = 1;
    return;
  }

  if (cmd === "runs") {
    if (!existsSync(RUNS_DIR)) {
      console.log(DIM("(no runs yet)"));
      return;
    }
    const files = readdirSync(RUNS_DIR).filter((f) => f.endsWith(".md")).sort().reverse().slice(0, 15);
    for (const f of files) console.log(`${f.replace(".md", "")}  ${DIM(`${RUNS_DIR}/${f}`)}`);
    return;
  }

  if (cmd === "config") {
    console.log(CONFIG_FILE);
    console.log(JSON.stringify(loadConfig(), null, 2));
    return;
  }

  if (cmd === "run") {
    let lead: string | undefined;
    const taskParts: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--lead" && rest[i + 1]) {
        lead = rest[++i];
      } else taskParts.push(rest[i]!);
    }
    const task = taskParts.join(" ").trim();
    if (!task) {
      console.error('usage: junto run "your task" [--lead claude|codex|gemini]');
      process.exitCode = 1;
      return;
    }
    const config = loadConfig();
    const leadAgent = lead ?? config.lead;
    console.log(BOLD(`Task → team (lead: ${leadAgent}; specialists: ${config.enabled.filter((a) => a !== leadAgent).join(", ") || "none"})`));
    const result = await orchestrate(task, process.cwd(), {
      lead,
      stream: (line) => console.log(DIM(line)),
    });
    if (result.delegations.length > 0) {
      console.log(`\n${BOLD("teamwork")}`);
      for (const d of result.delegations) {
        const mark = d.result.ok ? GREEN("✓") : RED("✗");
        console.log(`  ${mark} ${BOLD(d.spec.agent)} ${DIM(`(${Math.round(d.result.durationMs / 1000)}s)`)} — ${d.spec.task.slice(0, 90)}${d.spec.task.length > 90 ? "…" : ""}`);
      }
    }
    console.log(`\n${CYAN("━".repeat(Math.min(process.stdout.columns || 80, 100)))}`);
    console.log(`${BOLD(" FINAL ANSWER")}  ${DIM(`lead: ${result.lead} · specialists: ${result.delegations.map((d) => d.spec.agent).join("+") || "none"}`)}`);
    console.log(`${CYAN("━".repeat(Math.min(process.stdout.columns || 80, 100)))}\n`);
    console.log(renderMd(result.synthesis));
    if (result.facts.length) console.log(`\n${CYAN(`memory +${result.facts.length}`)} ${DIM(result.facts.map((f) => f.slice(0, 60)).join(" · "))}`);
    console.log(`\n${DIM(`full transcript: ${result.runFile}`)}`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  console.error(`unknown command: ${cmd}\n\n${HELP}`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(RED(`fatal: ${err instanceof Error ? err.message : String(err)}`));
  process.exit(1);
});
