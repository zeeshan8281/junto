# junto

**One task in. Claude, Codex and Gemini work it in parallel. One cross-examined answer out.**

```
$ junto run "give me three independent takes on whether $99 is too cheap for my pilot"

Task → team (lead: claude; specialists: codex, gemini)
[lead:claude] thinking…
[orchestrator] delegating to: codex, gemini
[codex] working… 12s elapsed
[gemini] working… 18s elapsed
[codex] done in 23s
[gemini] done in 31s
[lead:claude] synthesizing…

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 FINAL ANSWER  lead: claude · specialists: codex+gemini
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Both specialists independently flagged the same problem…
```

You already pay for these subscriptions. You already logged into their CLIs. junto is the layer that makes them work *together* — one command, no API keys, no server, no dashboard, no yaml.

## Why this exists

Every agent session is an island. Claude forgets what Codex did. Gemini never hears what either concluded. And you — the human — end up copy-pasting context between three tools like a very underpaid message bus.

junto removes you from the middle:

- **One prompt to the whole team.** A lead agent (default: Claude) reads your task, decides what to delegate, and specialists execute in parallel — headlessly, on your existing subscriptions.
- **Shared memory.** One plain markdown file every agent reads and writes. Facts persist across runs, across models, forever. Edit it by hand; it's just text.
- **Cross-examination by default.** The lead synthesizes specialist output and must state plainly what failed, what's unverified, and what it didn't check. Model diversity is used as a *corrective*, not a costume.

The name comes from Benjamin Franklin's **Junto** — the club he started in 1727 where a dozen working men met weekly to pool knowledge and critique each other's work. Franklin called it the best school he ever had. This is that, except the members are frontier models and it's 3 AM.

## Install

```bash
npm install -g @zeeshan8281/junto
```

**Prerequisites** — at least one of these CLIs, installed and logged in:

| Agent | CLI | Get it |
|---|---|---|
| Claude | `claude` | [Claude Code](https://docs.anthropic.com/en/docs/claude-code) |
| Codex | `codex` | [OpenAI Codex CLI](https://github.com/openai/codex) |
| Gemini | `agy` or `gemini` | [Antigravity](https://antigravity.google) / [Gemini CLI](https://github.com/google-gemini/gemini-cli) |

junto never sees your credentials. It shells out to the CLIs you already authenticated — their login, their billing, your subscription.

## Quickstart

```bash
# verify every connected account with a real live call
junto doctor

# teach the whole team something once — every agent knows it forever after
junto memory add "We build SoloTeam, a Slack-native client-ops copilot for small agencies"

# give the team a task
junto run "review the auth flow in src/ and tell me the worst thing about it"
```

That's the entire learning curve.

## How it works

```
                 ┌──────────────────────────────────────────┐
                 │  you: junto run "task"                    │
                 └────────────────┬─────────────────────────┘
                                  │
                          ┌───────▼────────┐
                          │  lead agent     │  reads task + shared memory
                          │  (claude)       │  plans, decides delegations
                          └───┬─────┬──────┘
                     DELEGATE │     │ DELEGATE
                ┌─────────────▼┐   ┌▼─────────────┐
                │ codex         │   │ gemini        │   parallel, headless,
                │ (specialist)  │   │ (specialist)  │   each with memory context
                └─────────────┬─┘   └─┬─────────────┘
                              └───┬───┘
                          ┌───────▼────────┐
                          │  lead again     │  synthesizes, states plainly
                          │                 │  what failed / is unverified
                          └───────┬────────┘
                                  ▼
                    one final answer + facts written
                    back to shared memory + full
                    transcript saved to ~/.junto/runs/
```

Delegation is explicit and inspectable: the lead emits structured `DELEGATE` lines, the orchestrator executes them, and every step lands in a transcript you can read afterward. No black box.

## Shared memory

```
~/.junto/memory/MEMORY.md     ← the brain. plain markdown. edit it, git it, whatever
~/.junto/memory/events.jsonl  ← append-only audit log
~/.junto/runs/                ← full transcript of every run
~/.junto/config.json          ← lead choice, enabled agents, timeouts
```

- Injected into **every** agent call — lead and specialists alike.
- Agents write durable facts back after each run, credited to whoever wrote them (`_(via codex)_`).
- Failed specialists can't write memory. Multi-line facts can't corrupt the file. Facts over 500 chars are rejected.
- Keyword recall: `junto memory recall "pricing decision"`.

Memory is deliberately a text file, not a vector database. You can read all of it. That's a feature.

## Commands

```
junto run <task> [--lead claude|codex|gemini]   run the team on a task
junto doctor                                    live-verify each connected account
junto agents                                    list agents, binaries, who's lead
junto memory                                    print shared memory
junto memory add <fact>                         write a durable fact
junto memory recall <query>                     search memory
junto runs                                      list past run transcripts
junto config                                    show config
```

## Configuration

`~/.junto/config.json` — created on first run:

```json
{
  "lead": "claude",
  "enabled": ["claude", "codex", "gemini"],
  "timeoutMs": 600000,
  "maxDelegations": 3,
  "extraArgs": {}
}
```

- `lead` — which agent plans and synthesizes. `--lead codex` overrides per-run. Useful when one provider rate-limits you: the team doesn't stop, it re-chairs the meeting.
- `extraArgs` — per-agent CLI flags, e.g. `{"codex": ["--sandbox", "workspace-write"]}` if you want specialists to write code. **Default is conservative:** junto passes no permission-bypass flags, so each CLI's own safety settings apply.

## What it's good at

- **Decisions you keep re-litigating.** Pricing, positioning, architecture — get three independent analyses and a synthesis in one shot.
- **Reviews with actual teeth.** One model reviews another's code/plan/copy. They don't know what the other said, so agreement means something.
- **Research with provenance.** Specialists read different sources in parallel; transcripts preserve who said what.
- **Rate-limit failover.** Claude's 5-hour cap hit at 3 AM? `--lead codex`. The team doesn't care.

## Honest limits

Read these before filing an issue:

- **Specialists share one working directory.** Parallel *writing* can collide. Semi-auto permissions make this mostly moot today; worktree isolation is on the roadmap.
- **The lead chooses whether to delegate.** It's judgment, not a hardwired pipeline. For small tasks it will answer alone — correctly.
- **Memory is keyword recall, not embeddings.** Fine for hundreds of facts. If you outgrow it, that's a good problem.
- **The whole model depends on vendors continuing to allow headless CLI use on consumer subscriptions.** Anthropic, OpenAI or Google could close that tomorrow. junto bets they won't, because power users are their best customers — but it's a bet.
- **Agents can still be wrong in chorus.** Cross-examination reduces confident nonsense; it doesn't eliminate it. Verifiable claims still need verifying.

## Prior art, honestly

junto is not the first tool in this space — [orc](https://www.npmjs.com/package/orc-ai), [agentteams](https://www.npmjs.com/package/agentteams-cli), [stigmergy](https://www.npmjs.com/package/stigmergy), and [hive](https://www.npmjs.com/package/@tt-a1i/hive) all orchestrate coding agents, mostly around dashboards, task boards, and persistent services. junto's bet is the opposite shape: **no server, no dashboard, no setup** — one command, one answer, a memory file you can read. If you want a control plane, use those. If you want a Friday-night Junto, use this.

## Development

```bash
git clone https://github.com/zeeshan8281/junto
cd junto
npm install
npm run build
npm test        # offline tests — no tokens spent
npm link        # puts junto on your PATH
```

## License

MIT
