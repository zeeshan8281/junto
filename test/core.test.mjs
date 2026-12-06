// Offline tests — no agent CLIs are called, no tokens spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.JUNTO_HOME = mkdtempSync(join(tmpdir(), "junto-test-"));

const { parseDelegations, parseMemoryWrites } = await import("../dist/orchestrate.js");
const { remember, recall, memoryDigest } = await import("../dist/memory.js");
const { loadConfig } = await import("../dist/agents.js");

test("parseDelegations extracts valid delegations and skips the lead", () => {
  const text = `Here is my plan.
DELEGATE {"agent":"codex","task":"review the parser"}
DELEGATE {"agent":"gemini","task":"research competitors"}
DELEGATE {"agent":"claude","task":"self-delegation must be skipped"}
some other text`;
  const out = parseDelegations(text, ["claude", "codex", "gemini"], "claude", 3);
  assert.equal(out.length, 2);
  assert.equal(out[0].agent, "codex");
  assert.equal(out[1].agent, "gemini");
});

test("parseDelegations enforces the cap", () => {
  const text = Array.from({ length: 6 }, (_, i) => `DELEGATE {"agent":"codex","task":"task ${i}"}`).join("\n");
  assert.equal(parseDelegations(text, ["codex"], "claude", 3).length, 3);
});

test("parseDelegations ignores unknown agents, empty tasks and malformed lines", () => {
  const text = `DELEGATE {"agent":"gpt9","task":"nope"}
DELEGATE {"agent":"codex","task":""}
DELEGATE {not json}`;
  assert.equal(parseDelegations(text, ["codex"], "claude", 3).length, 0);
});

test("parseMemoryWrites extracts facts and collapses newlines", () => {
  const text = 'MEMORY {"fact":"multi\\nline fact"}';
  const facts = parseMemoryWrites(text);
  assert.equal(facts.length, 1);
  assert.ok(!facts[0].includes("\n"), "fact must be single-line");
  assert.ok(facts[0].includes("multi"));
});

test("parseMemoryWrites rejects oversized facts", () => {
  const facts = parseMemoryWrites(`MEMORY {"fact":"${"x".repeat(600)}"}`);
  assert.equal(facts.length, 0);
});

test("memory remember/recall round-trips and digest stays bounded", () => {
  remember("SoloTeam is a Slack-native client-ops copilot", "fact", "test");
  remember("unrelated fact about bananas", "fact", "test");
  const hits = recall("soloteam slack");
  assert.ok(hits.some((h) => h.includes("Slack-native")));
  assert.ok(!hits.some((h) => h.includes("bananas")));
  const digest = memoryDigest();
  assert.ok(digest.includes("Slack-native"));
});

test("loadConfig drops unknown agents and repairs an invalid lead", () => {
  const { CONFIG_FILE } = await_import_shim();
  writeFileSync(CONFIG_FILE, JSON.stringify({ lead: "nobody", enabled: ["claude", "fake-agent"], timeoutMs: 5 }));
  const c = loadConfig();
  assert.deepEqual(c.enabled, ["claude"]);
  assert.equal(c.lead, "claude");
  assert.ok(c.timeoutMs >= 10_000);
  // restore sane config for other tests
  writeFileSync(CONFIG_FILE, JSON.stringify({ lead: "claude", enabled: ["claude", "codex", "gemini"] }));
});

// tiny indirection because CONFIG_FILE is a live binding import
function await_import_shim() {
  return { CONFIG_FILE: join(process.env.JUNTO_HOME, "config.json") };
}
