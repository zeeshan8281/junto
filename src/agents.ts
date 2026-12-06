// Adapters that run each installed agent CLI headlessly.
// Accounts are "connected" because each CLI is already logged in on this machine —
// agency never touches tokens, it shells out to the CLI you authenticated yourself.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENCY_HOME, ensureHome } from "./memory.js";

export interface AgentSpec {
  id: string;
  label: string;
  /** Binary candidates, in preference order. */
  bins: string[];
  /** Args to run a non-interactive prompt. */
  promptArgs: (opts: HeadlessOpts) => string[];
  /** How the prompt reaches the CLI: piped on stdin, or appended as one argv entry. */
  promptMode: "stdin" | "argv";
  /** Template for argv mode: {prompt} is replaced, e.g. "--print={prompt}". */
  promptArgv?: (prompt: string) => string;
  env?: Record<string, string>;
}

export interface HeadlessOpts {
  cwd: string;
  model?: string;
  timeoutMs: number;
  extraArgs?: string[];
}

export interface AgentRunResult {
  agent: string;
  ok: boolean;
  output: string;
  error?: string;
  durationMs: number;
  exitCode: number | null;
}

const GEMINI_BIN_DIR = join(process.env.HOME ?? "", ".gemini", "bin");

export const AGENTS: Record<string, AgentSpec> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    bins: ["claude"],
    promptArgs: () => ["-p", "--output-format", "text"],
    promptMode: "stdin",
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    bins: ["codex"],
    promptArgs: () => ["exec", "--skip-git-repo-check", "-"],
    promptMode: "stdin",
  },
  gemini: {
    id: "gemini",
    label: "Gemini (Antigravity)",
    bins: [join(GEMINI_BIN_DIR, "agy"), "gemini", "agy"],
    promptArgs: (opts) => ["--output-format", "text", "--disable-slash-commands", "--print-timeout", `${Math.ceil(opts.timeoutMs / 60000)}m`],
    // agy takes the prompt as the --print flag VALUE (not stdin, not positional).
    promptMode: "argv",
    promptArgv: (prompt) => `--print=${prompt}`,
  },
};

export interface AgencyConfig {
  lead: string;
  enabled: string[];
  timeoutMs: number;
  maxDelegations: number;
  extraArgs: Record<string, string[]>;
}

export const CONFIG_FILE = join(AGENCY_HOME, "config.json");

export function loadConfig(): AgencyConfig {
  ensureHome();
  const def: AgencyConfig = {
    lead: "claude",
    enabled: ["claude", "codex", "gemini"],
    timeoutMs: 10 * 60_000,
    maxDelegations: 3,
    extraArgs: {},
  };
  if (!existsSync(CONFIG_FILE)) {
    writeFileSync(CONFIG_FILE, JSON.stringify(def, null, 2) + "\n");
    return def;
  }
  try {
    const merged = { ...def, ...(JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Partial<AgencyConfig>) };
    // validate rather than trust: a corrupt config must fail loudly, not silently misroute work
    merged.enabled = merged.enabled.filter((a) => {
      if (!AGENTS[a]) process.stderr.write(`config warning: ignoring unknown agent "${a}" in enabled\n`);
      return Boolean(AGENTS[a]);
    });
    if (!AGENTS[merged.lead] || !merged.enabled.includes(merged.lead)) {
      process.stderr.write(`config warning: lead "${merged.lead}" is not a valid enabled agent, falling back to claude\n`);
      merged.lead = merged.enabled.includes("claude") ? "claude" : merged.enabled[0] ?? "claude";
    }
    if (!Number.isFinite(merged.timeoutMs) || merged.timeoutMs < 10_000) merged.timeoutMs = def.timeoutMs;
    if (!Number.isInteger(merged.maxDelegations) || merged.maxDelegations < 0) merged.maxDelegations = def.maxDelegations;
    return merged;
  } catch {
    process.stderr.write("config warning: config.json is not valid JSON, using defaults\n");
    return def;
  }
}

export function resolveBin(spec: AgentSpec): string | null {
  for (const bin of spec.bins) {
    if (bin.includes("/") && existsSync(bin)) return bin;
    // which-style lookup on PATH
    const paths = (process.env.PATH ?? "").split(":");
    for (const dir of paths) {
      const full = join(dir, bin);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

/** Run one headless prompt against an agent. Prompt goes in on stdin. */
export function runHeadless(agentId: string, prompt: string, opts: HeadlessOpts): Promise<AgentRunResult> {
  const spec = AGENTS[agentId];
  if (!spec) return Promise.resolve({ agent: agentId, ok: false, output: "", error: `unknown agent "${agentId}"`, durationMs: 0, exitCode: null });
  const bin = resolveBin(spec);
  if (!bin) return Promise.resolve({ agent: agentId, ok: false, output: "", error: `${spec.label} binary not found (looked for: ${spec.bins.join(", ")})`, durationMs: 0, exitCode: null });

  const promptArg = spec.promptMode === "argv" && spec.promptArgv ? [spec.promptArgv(prompt)] : [];
  // codex exec prints thinking/status chrome on stdout; -o writes just the final message.
  const lastMsgFile = agentId === "codex" ? join(tmpdir(), `agency-codex-${process.pid}-${Date.now()}.md`) : null;
  const outputArgs = lastMsgFile ? ["-o", lastMsgFile] : [];
  const args = [...spec.promptArgs(opts), ...outputArgs, ...(opts.extraArgs ?? []), ...promptArg];
  const started = Date.now();

  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, opts.timeoutMs);

    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ agent: agentId, ok: false, output: out, error: e.message, durationMs: Date.now() - started, exitCode: null });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (lastMsgFile) {
        try {
          const clean = readFileSync(lastMsgFile, "utf8").trim();
          if (clean) out = clean;
        } catch { /* fall back to stdout */ }
        try { unlinkSync(lastMsgFile); } catch { /* ignore */ }
      }
      const durationMs = Date.now() - started;
      if (killed) {
        resolve({ agent: agentId, ok: false, output: out, error: `timed out after ${Math.round(opts.timeoutMs / 1000)}s`, durationMs, exitCode: code });
      } else {
        resolve({
          agent: agentId,
          ok: code === 0 && out.trim().length > 0,
          output: out.trim(),
          error:
            code === 0
              ? out.trim()
                ? undefined
                : "empty output"
              : err.trim().slice(0, 2000) || out.trim().slice(0, 1000) || `exit code ${code}`,
          durationMs,
          exitCode: code,
        });
      }
    });
    if (spec.promptMode === "stdin") child.stdin.write(prompt);
    child.stdin.end();
  });
}

/** Real auth/availability check: a tiny real prompt through each CLI. */
export async function doctorAgent(agentId: string, cwd: string, timeoutMs = 120_000): Promise<AgentRunResult> {
  return runHeadless(agentId, "Reply with exactly: OK", { cwd, timeoutMs });
}
