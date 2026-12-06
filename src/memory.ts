// Shared memory: one durable store at ~/.agency/memory that every agent
// (claude/codex/gemini) reads from and writes to through the orchestrator.
// Facts live in MEMORY.md (human-editable), events in events.jsonl (audit).

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const legacyHome = join(homedir(), ".agency");
export const AGENCY_HOME =
  process.env.JUNTO_HOME ??
  process.env.AGENCY_HOME ??
  (existsSync(legacyHome) ? legacyHome : join(homedir(), ".junto"));
export const MEMORY_DIR = join(AGENCY_HOME, "memory");
export const MEMORY_FILE = join(MEMORY_DIR, "MEMORY.md");
export const EVENTS_FILE = join(MEMORY_DIR, "events.jsonl");
export const RUNS_DIR = join(AGENCY_HOME, "runs");

export function ensureHome(): void {
  mkdirSync(MEMORY_DIR, { recursive: true });
  mkdirSync(RUNS_DIR, { recursive: true });
  if (!existsSync(MEMORY_FILE)) {
    writeFileSync(
      MEMORY_FILE,
      "# Agency shared memory\n\nFacts, decisions and preferences every agent remembers. " +
        "Edit by hand or let runs append to it. Keep it durable knowledge, not chit-chat.\n",
    );
  }
}

export interface MemoryEvent {
  ts: string;
  kind: "fact" | "decision" | "voice" | "context" | "run";
  agent?: string;
  content: string;
}

function logEvent(e: MemoryEvent): void {
  appendFileSync(EVENTS_FILE, JSON.stringify(e) + "\n");
}

/** Append a durable fact to shared memory. */
export function remember(content: string, kind: MemoryEvent["kind"] = "fact", agent?: string): void {
  ensureHome();
  const line = `\n- ${content}${agent ? ` _(via ${agent})_` : ""}`;
  appendFileSync(MEMORY_FILE, line);
  logEvent({ ts: new Date().toISOString(), kind, agent, content });
}

/** The digest injected into every agent prompt. Capped so it can't blow up context. */
export function memoryDigest(maxChars = 12_000): string {
  ensureHome();
  const text = readFileSync(MEMORY_FILE, "utf8");
  if (text.length <= maxChars) return text;
  const head = text.slice(0, 2000);
  const tail = text.slice(-(maxChars - 2000));
  return `${head}\n\n…(memory truncated, oldest middle entries omitted)…\n\n${tail}`;
}

/** Simple keyword recall: lines matching any query term, newest-relevant first. */
export function recall(query: string, limit = 20): string[] {
  ensureHome();
  const terms = query.toLowerCase().split(/\W+/).filter((t) => t.length > 2);
  if (terms.length === 0) return [];
  const lines = readFileSync(MEMORY_FILE, "utf8").split("\n").filter((l) => l.trim().startsWith("-"));
  const scored = lines
    .map((line, idx) => {
      const lower = line.toLowerCase();
      const score = terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
      return { line, score, idx };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || b.idx - a.idx);
  return scored.slice(0, limit).map((r) => r.line.replace(/^-\s*/, ""));
}

export function listMemory(): string {
  ensureHome();
  return readFileSync(MEMORY_FILE, "utf8");
}

export function logRunEvent(summary: string): void {
  ensureHome();
  logEvent({ ts: new Date().toISOString(), kind: "run", content: summary });
}
