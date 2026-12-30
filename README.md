# tagteam (tagteam-ai)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-mhrabea-tagteam-ai-0d0d8edc/badge.svg)](https://www.tensorblock.co/mcp/servers/github-mhrabea-tagteam-ai-0d0d8edc)

[![npm](https://img.shields.io/npm/v/tagteam-ai)](https://www.npmjs.com/package/tagteam-ai) [![CI](https://github.com/MHRabea/tagteam-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/MHRabea/tagteam-ai/actions/workflows/ci.yml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE) [![GitHub stars](https://img.shields.io/github/stars/MHRabea/tagteam-ai?style=social)](https://github.com/MHRabea/tagteam-ai) [![tagteam MCP server](https://glama.ai/mcp/servers/MHRabea/tagteam/badges/score.svg)](https://glama.ai/mcp/servers/MHRabea/tagteam)

[العربية](README.ar.md) · English

### Your AI coding agent stopped mid-task. The next one continues from the exact next step.

tagteam (`npm i -g tagteam-ai`) saves a Git-checked handoff for the next coding session. Use it after compaction, when switching agents, or to recover from an interrupted session.

- **No re-explaining.** The next session gets the task, what's done, the ONE next step, test status and what was *not* checked yet.
- **No stale plans.** The handoff is compared with git first: "2 new commits since the handoff, touching 3 files".
- **Rules that hold.** "Don't touch `src/payments/**`" is blocked during the session (file edits and shell writes, in Claude Code, Gemini CLI and Antigravity), flagged at handover, and fails the pull request in CI.

Works with **Claude Code, Codex, Gemini CLI, Antigravity, Cursor, OpenCode, Cline and Aider**, on your own logins and keys. Local, free, Apache-2.0.

```powershell
npm i -g tagteam-ai          # or brew / scoop, see "Install"
tagteam setup                # in your repo: finds your agents and wires each one
```

For saved work, run `tt session list` and `tt session select 1` from your project folder. To continue the newest checkpoint in a new Windows PowerShell window, run `tt run codex --latest --new-terminal` or use the `claude` profile. The short `tt` command is installed with `tagteam-ai`.

Restart your agent in the repo. In Codex, review and trust the tagteam hooks from `/hooks` in the CLI or **Settings → Hooks** in the desktop app. Add a rule with `tagteam constraint "Don't change the payment gateway" --paths "src/payments/**"`.

## The simple guide

Think of tagteam as a notebook your AI agents share. While one works, tagteam writes down where it is. The next one
reads the notebook and carries on.

### Step 1: set up once

1. Open a terminal in your project folder.
2. Install tagteam:
   ```
   npm i -g tagteam-ai
   ```
3. Set it up:
   ```
   tagteam setup
   ```
   tagteam finds Claude Code and Codex on your computer. If you have both, it asks once: "When one stops on a usage
   limit, start the other one by itself?" Type `y` for yes.
4. Sign in to every account you have, all at once. Type the line that fits you:

   | You have | Type |
   |---|---|
   | One Claude Code account and one ChatGPT (Codex) account | `tt auth` |
   | Two Claude Code accounts | `tt auth claude` |
   | Two ChatGPT (Codex) accounts | `tt auth chatgpt` |

   A browser opens for each account. Check it shows the right account, then sign in. Then check that every account
   says `signed in`:
   ```
   tt auth plans
   ```
5. Add the plugins, so you can just talk to your agent instead of typing commands.

   In Claude Code:
   ```
   claude plugin marketplace add MHRabea/tagteam-ai
   claude plugin install tagteam@tagteam
   ```
   In Codex:
   ```
   codex plugin marketplace add MHRabea/tagteam-ai
   codex plugin add tagteam@tagteam
   ```

If something isn't ready later (an account signed out, or Codex hasn't trusted tagteam's hooks yet), the agent tells
you at the start of the session, with the command that fixes it.

### Step 2: you don't need to save by hand

tagteam saves for you. After every reply the agent gives, it saves a checkpoint: the task, the files changed, the
latest test results and your rules. It saves again when the session ends and before the chat is compacted. So the
notebook is never more than one reply behind, even if the agent stops without warning.

This works in Claude Code (terminal and desktop app) and in the Codex CLI, once Codex trusts tagteam's hooks. The one
exception is the ChatGPT desktop app's Work mode: see "Codex Work mode" below.

Want to save right now anyway? Say:
```
save a tagteam handoff
```

### Step 3: pick what is happening right now

**Starting new work.** Just start working. tagteam loads the notebook by itself. In a terminal:
```
tt run claude
```
(or `tt run codex`)

To keep the saved context but decide yourself what to do, add `--fresh`: `tt run codex --fresh`. The agent waits for your
prompt instead of continuing the last task.

**You want the other AI to take over.** In Claude Code, say `hand this to Codex`. In Codex, say
`hand this to Claude Code`. It saves and opens the other one: the desktop app if you're in one, a terminal otherwise.
In a terminal:
```
tt switch codex
```
(or `tt switch claude`)

**The agent stopped (usage limit, crash, closed window).** You can't ask a stopped agent to save, and you don't need
to: the last checkpoint is already there. Open the other AI in the same project and say:
```
continue from the tagteam handoff
```
In a terminal, `tt switch codex` or `tt switch claude` does the same. Before the next agent trusts the checkpoint,
tagteam compares it with git, so edits from the last reply are included too. If you started with `tt run` and said
yes to auto-switch, tagteam starts the other AI by itself.

**The chat got long and was compacted.** Nothing to do. tagteam reminds the agent of your rules and unfinished checks.

**You want the other AI to do one small job while you keep working.** Say `/tagteam:delegate <the job>` in Claude
Code, or `give Claude Code this task: <the job>` in Codex. In a terminal:
```
tt delegate --task <short-name> "<the job>"
```

**A big job, and you want both AIs on it at once.** Commit your changes first, then say
`split this between Claude and Codex: <the job>`. In a terminal:
```
tt split <short-name> "<the job>"
```
Each AI works on different files, on its own branch. When they finish, merge the parts that passed:
```
tt split merge <short-name>
```

**Coming back tomorrow.** Say `continue from the tagteam handoff`. To pick an older task in a terminal:
```
tt session list
tt session select 1
```

### Codex Work mode: save as you go

Work mode in the ChatGPT desktop app runs on OpenAI's servers, so tagteam's hooks don't run there and nothing is
saved by itself. tagteam asks the agent to save after every step that changes files. But if it hits a usage limit before its next save, that last step's notes are lost. Your files aren't: every file it
changed is still in your project, and the next agent sees those changes through git.

To stay safe in Work mode:
- Use the Codex CLI (terminal) for long jobs. It has the hooks.
- Or say `save a tagteam handoff` after each big step.

### Two accounts of the same AI

To move to your second account, type `tt switch claude2` or `tt switch codex2`. tagteam never does that by itself:
it's your choice, and only for an account that's really yours to use (for example, work and personal). Using extra
accounts to get past a usage limit can break the provider's terms.

More detail: [step-by-step quick start](docs/quick-start.md) (also `tt guide`).

## First handoff

**New here, or have two accounts?** Follow the [step-by-step quick start](docs/quick-start.md), or run `tt guide`.

See the [complete Windows user guide](docs/user-guide.md) for setup, terminal recovery, and switching between Claude Code and Codex in the terminal or desktop apps.

After saving a handoff, run **`tt app codex`** or **`tt app claude`** in the checkout. Add `--task fix-retries` for a named task or `--dry-run` to preview. This requests a new local project draft with the exact saved handoff ID. Check the folder and model in the app, then send. The app controls the model and account. The draft asks for an explicit handoff because a host may have no local hooks or transcript.

**Working in a sandbox?** If writes to the default store are denied, TagTeam saves a private, Git-ignored checkpoint in `.tagteam/inbox`. Continue with `tagteam resume` or `tagteam restore <id>` immediately in the same checkout. The next authorized CLI or MCP access imports pending records and verifies them before cleanup. No background service is needed. Keep the same task ID across sessions.

If the desktop host exposes no MCP tools, use the CLI in the checkout. Run `tagteam sync --status` for diagnostics, `tagteam sync --dry-run` for a read-only check, or `tagteam sync` to retry. See [desktop troubleshooting and recovery](docs/user-guide.md#desktop-mcp-and-pending-handoffs).

Run `tt destination codex desktop` or `tt destination claude desktop` to prefer that app for MCP handoffs in this checkout. Run `tt destination` to see both preferences. Use `terminal` to reset either one. An explicit `continue_in` request such as `{"to":"codex","destination":"desktop"}` overrides the preference. Other profiles and `tt run` still use a terminal.

1. Sign in to each agent you want to use. For Codex CLI, run `codex login` and finish the browser sign-in. For the desktop app, sign in there and open your project.
2. In a terminal in your Git checkout, run `tagteam setup` once. It wires every agent it finds and adds a `claude`
   and a `codex` profile on your own logins (no keys), so there is nothing else to configure.

3. Start a task in Claude Code, then ask it to save a handoff after a meaningful step. In Claude Code you can use `/handoff`.

   ```powershell
   tagteam run claude --task fix-retries
   ```

4. To continue in Codex, start it with the same task name:

   ```powershell
   tagteam run codex --task fix-retries
   ```

   In the desktop app, open the same checkout. If you've configured tagteam MCP in Codex, ask it to load and save task `fix-retries`. Otherwise run `tagteam resume --task fix-retries` and paste the output into the thread. When saving from that thread, tell Codex to use `--task fix-retries` on the capture command.

### Resume after an interruption

From your project folder, these commands work without a signed-in agent:

```powershell
tagteam save
tagteam sessions
tagteam sessions --all
```

`save` captures the current Git state and carries forward your last saved task context. To recover an earlier checkpoint, copy its ID from `sessions` and run `tagteam restore <handoff-id>`. Run it in the matching checkout or use `--repo` with the path printed by `sessions --all`. The angle brackets show where your actual ID goes.

- Use a different `--task` name for every independent task. Run `tagteam log` to see saved IDs and task names. Named handoffs stay local and use their own history. Existing unnamed handoffs still load without a flag. Use separate Git worktrees if two tasks need independent file changes.
- If your terminal is in another folder, add `--repo` with the checkout path, for example `tagteam resume --repo "D:\Projects\my-app" --task fix-retries`. Use the exact checkout or worktree where the changes live.
- Claude Code and supported Codex hooks save local Git state and available recent user messages after a turn, before compaction, and at session end. Ask the agent to save structured progress as it works, including test results, evidence and the next step. If the agent or provider is unavailable, resume from the last local checkpoint when an agent is available.
- For a session already in progress, use its local JSONL transcript path and session ID. Tagteam checks that the session belongs to the selected checkout, saves up to five recent user messages with redaction, and routes subsequent hooks for that session to the named task. Ask the agent to save a structured handoff from its earlier context for decisions and results.

  ```powershell
  tagteam save --transcript "C:\path\to\transcript.jsonl" --session "<session-id>" --task fix-retries
  ```

- If Codex needs to write to an extra folder, explicitly add it with `tagteam run codex --task fix-retries --add-dir "D:\Projects\shared"`. Repeat `--add-dir` for each folder. Native agent sign-ins and permissions are managed by each client.

Only use Claude Code? Install it as a plugin instead, from inside Claude Code (2.1.275 or later):

```
/plugin install tagteam --marketplace MHRabea/tagteam-ai
```

![tagteam live run: real Claude Code fixes step 1 and saves a handoff, real Codex continues with step 2, real Claude Code picks it back up from Codex's handoff and writes the tests; 5/5 pass and the protected gateway file is untouched](https://raw.githubusercontent.com/MHRabea/tagteam-ai/main/docs/switch.gif)

<sub>A live run on one task: real Claude Code (2.1.330) → real Codex (0.172) → real Claude Code, through tagteam. The handoff, the agents' replies (excerpts, cut where marked …) and the command output are as they happened. An earlier demo with the summarizer writing the handoff after a usage limit: [docs/demo.gif](docs/demo.gif).</sub>

**Configure a profile chain for the terminal:**

```powershell
tagteam profile add claude
tagteam profile add deepseek --key      # or codex on your ChatGPT login, or any provider you already pay for
tagteam run claude                      # when Claude exits, choose whether to continue with another profile
```

If tagteam saves you from re-explaining a project, a ⭐ on GitHub helps other developers find it.

### The loop, without you doing anything

1. You run `tagteam` instead of `claude`. The agent starts with the saved context: task, next action, rules, drift warnings.
2. The session ends: usage limit, crash, closed window, or you just want a second opinion.
3. **tagteam saves progress.** The agent writes a structured handoff with `/handoff` or MCP. Hooks save checkpoints, and the launcher can use a configured summarizer on exit. When a named Codex task has no trusted hook transcript and no structured save, the launcher saves Git state. You can recover recent messages later with `tagteam attach`.
4. **The handoff is checked.** Missing pieces ("no test status", "next action is vague") are reported to the agent while it can still fix them, and to the next one.
5. **The next agent starts.** tagteam proposes the next profile in your chain, or with `--auto-switch` starts it by itself when the session ended on a usage limit.
6. **It continues from the next step**, with a warning if commits or edits happened since the handoff.

Your own keys and logins only: tagteam never shares, stores or switches subscription logins.

---

## Install

| | |
|---|---|
| npm (any OS, Node 20+) | `npm i -g tagteam-ai` |
| Homebrew (macOS, Linux) | `brew tap MHRabea/tagteam-ai https://github.com/MHRabea/tagteam-ai` then `brew install tagteam` |
| Scoop (Windows) | `scoop bucket add tagteam https://github.com/MHRabea/tagteam-ai` then `scoop install tagteam` |

| Claude Code plugin | `/plugin install tagteam --marketplace MHRabea/tagteam-ai` in Claude Code, or `claude plugin marketplace add MHRabea/tagteam-ai` then `claude plugin install tagteam@tagteam` in a terminal |

Brew and Scoop install Node for you if it is missing.

Then run `tagteam setup` in each repo. It registers the repo and wires every agent it finds on your machine
(by command on PATH or config folder); `--agent 'claude,codex'` picks them yourself, `--dry-run` shows what it
would do. It is safe to run again.

**The plugin** gives Claude Code the hooks (context at session start and after compaction, saves after turns, on compaction
and exit, the edit guard), the MCP server, the `tagteam` skill and `/tagteam:handoff`, in every repo, with no
setup per repo. Claude can run `tagteam` in its own shell; for the CLI in your own terminal (`tagteam guard off`,
other agents), install the npm package too. If a repo already has tagteam's hooks from `tagteam install claude`,
or you start Claude with `tagteam run`, the plugin's hooks step aside, so nothing runs twice.

## Works with your agent

`tagteam install <agent>` wires tagteam into a repo once:

| Agent | Context at start | Saves handoffs | Edit guard | What it writes |
|---|:-:|:-:|:-:|---|
| Claude Code | ✅ hook | ✅ hook + MCP | ✅ files + shell | `.claude/settings.local.json`, `.mcp.json` |
| Gemini CLI | ✅ hook | ✅ hook + MCP | ✅ files + shell | `.gemini/settings.json`, `GEMINI.md` |
| Antigravity (CLI, App, IDE) | ✅ hook | ✅ hook + MCP | ✅ files + shell | `.agents/hooks.json`, `.agents/mcp_config.json`, `AGENTS.md` |
| Codex | session hook + rules file | checkpoints with trusted hooks, structured saves via MCP / CLI | CI + status | `AGENTS.md`, `.codex/hooks.json` |
| OpenCode | rules file | ✅ plugin (after each edit) + MCP | CI + status | `AGENTS.md`, `opencode.json`, `.opencode/plugins/tagteam.js` |
| Cursor | rules file | MCP / CLI | CI + status | `.cursor/rules/tagteam.mdc` |
| Cline | rules file | MCP / CLI | CI + status | `.clinerules/tagteam.md` |
| Aider | `/run tagteam resume` | `/run tagteam capture` | CI + status | `CONVENTIONS.md`, `.aider.conf.yml` |

Agents without hooks still get the rules at session start and are checked by `tagteam status` and the GitHub Action. Re-running an install only replaces tagteam's own entries.

The [VS Code extension](vscode/) shows in the status bar whether the handoff is fresh, stale or breaking a rule, whatever agent wrote it.

## Why

Long AI coding sessions get lost in four common ways:

- **Compaction:** the agent summarizes 200 messages and forgets the one rule that mattered.
- **A new session:** you explain the project again.
- **Switching agents:** none of the context comes with you.
- **Stale summaries:** "continue where you left off" points at code that changed an hour ago.

tagteam fixes all four with a small local CLI.

## What makes it different

| | Native resume | Memory / rules files | Provider switchers | **tagteam** |
|---|:-:|:-:|:-:|:-:|
| Works across different agents (Claude Code, Codex, any MCP client) | – | partial | – | ✅ |
| **After compaction:** lists the rules, open steps and checks the agent's own summary left out | – | – | – | ✅ |
| **Drift detection:** warns when the repo changed since the handoff | – | – | – | ✅ |
| **Handoff check:** tells the agent what its handoff is missing, while it can still fix it | – | – | – | ✅ |
| Handoff written even when the agent hit its limit or crashed | – | – | – | ✅ |
| **Auto-switch** to the next agent on a detected usage limit (opt-in) | – | – | partial | ✅ |
| **Guardrails:** rules bound to file paths, checked against your diff | – | – | – | ✅ |
| **Edits to protected paths blocked during the session** (Claude Code) | – | – | – | ✅ |
| **Claimed vs actual:** re-runs the handoff's tests and tells the next agent if "pass" was false | – | – | – | ✅ |
| **Team rules in CI:** the same rules fail a pull request (GitHub Action) | – | – | – | ✅ |
| Nothing added to your repo (unless you opt in to shared rules) | ✅ | – | ✅ | ✅ |
| Secrets redacted before anything is saved | n/a | – | n/a | ✅ |

### After compaction: what the summary left out

When Claude Code compacts a long session, the agent goes on from a summary it wrote itself, and a rule you gave at
the start may not be in it. tagteam saves a handoff just before compaction. Right after it, the agent gets a note
that this is the same session (nothing crashed, no other agent took over) and what the session had before compaction:
your last request, its plan, the files it changed and anything that failed.

Claude Code writes the compaction summary a moment after that, so with your next message tagteam reads it and tells
the agent which rules, open plan steps and unfinished checks **the summary does not mention**. If it kept them all,
tagteam says nothing.

```
### ⚠ The compaction summary left these out — they still apply
- Rule: Never change the public API of fetch.js
- Open step: Add tests for backoff
- Not checked yet: Refund flow on the sandbox
```

The match is by words, so a reworded item still counts as kept and an item can be listed when it was only
paraphrased. Codex encrypts its summary, so after a Codex compaction tagteam lists every rule, open step and check.

### Drift detection

Every handoff records the branch, HEAD and dirty files. When the next session starts, tagteam compares that state with the repo:

```
## ⚠ Drift since handoff — verify before trusting it
- 2 new commit(s) since the handoff, touching 3 file(s): src/billing.js, test/billing.test.js, package.json.
- Uncommitted changes differ from the handoff. Newly modified: src/gateway.js.
```

### Guardrails: blocked in the session, flagged at handover, failed in CI

```powershell
tagteam constraint "Do not change the payment gateway interface" --paths "src/payments/gateway.*"
```

Only add `--paths` when agents must stay out of those files: every agent edit to them is blocked. A rule about what to write ("no secrets in handoffs") needs no paths. To see or fix rules:

```powershell
tagteam constraint list                 # numbered, with what each one blocks
tagteam constraint edit 3 --no-paths    # keep the rule, stop it blocking files
tagteam constraint remove 3
```

One rule, three layers:

![A real Claude Code session: asked to add a retry to src/payments/gateway.js, its Write is blocked by tagteam's hook, and the agent stops and asks instead of working around it](https://raw.githubusercontent.com/MHRabea/tagteam-ai/main/docs/guard.gif)

<sub>Recorded from a real headless Claude Code session (2.1.330) with tagteam's hook; the agent's reply is quoted as written, with the proposed code cut.</sub>

1. **During the session (prevention).** In Claude Code, tagteam's `PreToolUse` hook refuses the edit before it happens and tells the agent why. Tested with real Claude Code: the file stays untouched, and the agent stops and asks you instead of working around it:
   > I didn't change the file, because a tagteam guard hook blocked the edit: `src/payments/**` is protected by the rule "Do not change the payment gateway"…

   The same hook reads shell commands (the Bash and PowerShell tools) and blocks the common ways they write, move or delete files: `>` / `>>`, `tee`, `sed -i`, `perl -i`, `rm`, `mv`, `cp`, `dd of=`, `git checkout --` / `restore` / `rm`, and PowerShell's `Set-Content`, `Out-File`, `Remove-Item`, `Move-Item`… Deleting a folder that holds protected files (`rm -rf src`) or a glob that reaches them (`rm src/*`) counts too. Tested with real Claude Code: asked to run `sed -i` on the gateway, it was blocked and the file stayed untouched, while ordinary commands ran as usual. It reads commands, it does not run them, so a script or a `python -c` one-liner can still get past it; the next two layers catch that.
2. **At handover (detection).** Every agent sees the rule at session start, and `tagteam status` flags any diff that touches those paths (exit code 2). This also catches writes the hook can't see, such as scripts, and agents without hooks (Codex).
3. **In CI (gate).** `tagteam check` and the GitHub Action fail a pull request that touches the path (below).

Need to change a protected file yourself? Run `tagteam guard off` in your own terminal (per repo), make the change, then `tagteam guard on`. It refuses to run without a terminal, so an agent cannot switch off its own guard; in CI use `TAGTEAM_GUARD=off`. While a rule is active, agents also cannot edit tagteam's own rules and settings or the `.claude/settings*.json` that runs the hook. Matching ignores letter case on Windows and macOS and follows symlinks. A rule saved with `--warn-only` warns but never blocks. If the guard itself fails, it blocks the action and says so instead of letting it through; `TAGTEAM_GUARD=off` lets actions through until it is fixed.

### Team rules that also guard your pull requests

Add `--shared` and the rule goes into `.tagteam/constraints.json` in the repo (the only file tagteam ever writes there, and only when you ask). Commit it: every teammate's agent gets the rule, and CI enforces it.

```powershell
tagteam constraint "Payments code changes need a review from the payments team" --paths "src/payments/**" --shared
tagteam check --base main     # files changed on this branch vs the rules; exit 2 on a hit
```

On GitHub, add the action to any workflow. A pull request that touches a protected path fails, with an annotation on each file:

```yaml
on: pull_request
jobs:
  guardrails:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: MHRabea/tagteam-ai@v0.9.10
```

The same rule your AI agent was told about at session start is the one your CI checks, so an agent (or a person) can't quietly change a file you protected.

### Team handoffs: continue a teammate's session

```powershell
tagteam share on      # from now on, every agent handoff is also written to .tagteam/handoff.json
git add .tagteam && git commit -m "handoff"
```

A teammate pulls, opens any agent, and it starts from your handoff, with drift measured against the commit it was written on. Your own messages, the transcript path and the session id stay on your machine. `tagteam share` (without `on`) shares just the latest handoff once.

On a pull request, the action can comment with the handoff, what changed since it and any protected path touched, and keep that one comment up to date:

```yaml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  tagteam:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: MHRabea/tagteam-ai@v0.9.10
        with:
          comment: true
```

`tagteam report --base main` prints the same comment locally.

### A handoff that survives rate limits

When an agent exits without saving a handoff (limit hit, crash, window closed), a cheap model from one of your other profiles writes it. That model gets the redacted transcript and the diff. If no other profile has a key, tagteam saves the git state and your last messages.

### Auto-switch on a usage limit

`tagteam --auto-switch` (or `"autoSwitch": true` in `~/.tagteam/profiles.json`) starts the next profile by itself when the session ended on a usage or rate limit. tagteam reads it from the end of the agent's own transcript (Claude Code's limit and API-error messages, Codex error events), not from guesses: a session that merely talks about rate limits never triggers it. Each profile is skipped at most once per run, so if every provider is limited, tagteam stops and asks.

### Claimed vs actual: `tagteam verify`

A handoff that says "tests: pass" is a claim. `tagteam verify` re-runs the handoff's own test command and compares:

```
Handoff 2026-11-28T09-12-03-120Z claims tests: pass
Command from the handoff: npm test
Run this command in the repo? [y/N] y
...
✗ tagteam verify: claimed pass, but the tests FAIL now. The next agent will see this result.
```

A result can also be older than the code: the agent runs the tests, edits more, then saves a handoff with the old result. In Claude Code, Gemini CLI and Antigravity, tagteam's hook notes the code each test run sees. When files changed after the run the result came from, the next agent is told so and asked to re-run all of the tests:

```
## ⚠ Test result is older than the code
The tests last ran at 2026-12-15T10:42 (`npm test`), and the code changed after that run: test/calc.test.js.
The "fail" result was not produced by the current code: it may no longer hold, or fail for a different reason.
```

A pass also only covers what ran. The agent lists checks that still have to run in `pending_checks`, each with the reason it hasn't run, and the next agent sees them first:

```
## ⚠ Not checked yet — do not treat this work as verified
- refund path against the payment sandbox (not run: no sandbox key here)
The test result below says pass, but it does not cover these.
```

The next agent's context then says what was actually re-run and what it returned, instead of the previous agent's word for it. A test result that was never re-run is labelled as a claim. The command comes from a handoff an agent wrote, so tagteam shows it and asks before running it (`--yes` to skip the prompt for commands you trust), and never runs it on its own.

### Handoff check

A handoff with "next: continue" is not a handoff. tagteam checks each one for a task, ONE concrete next action, test status and listed progress. When the agent saves through MCP, it gets the gaps back immediately ("No test status: the next agent cannot tell whether the code currently passes") and can save again. The next agent sees any remaining gaps, and so does `tagteam status`. The check is advisory: it never fails a build.

## Dashboard

```bash
tt dashboard
```

Opens a local page with every repo tagteam knows: what needs you (an agent finished its turn or stopped on a usage limit,
tests fail, a rule was touched), which agents are working, and a track of which agent had each repo when, over 24 hours or 7 days.
Pick a repo for its task, next step, tests, rules, open checks and recent sessions, with commands to copy.

- It only looks: there are no buttons that change anything, and it reads git without taking its lock.
- It runs on your computer, at an address with a random part, and nothing is sent anywhere. What you and the agents said is not shown.
- An agent counts as working while its session file keeps changing. One waiting for your permission looks the same as a
  closed one: "No recent activity" after 15 minutes.
- `--port 4517` keeps the port fixed, `--no-open` only prints the address, `--json` prints the data once.

## Benchmark: does the next agent continue from the right step?

[bench/](bench/) holds repos stopped in the middle of a task, each with the handoff the last session left. A fresh agent is asked which file it would change first: once with only the task title ("continue the refunds task"), once with the tagteam context. It runs read-only, in throwaway repos, on your own agent login:

```powershell
node bench/run.mjs --agent claude     # or codex, gemini; mock checks the harness without an agent
```

The scenarios cover a half-built feature, a test that fails for a cause in another file, a step a teammate already committed (drift), a decision that is not in the code yet, and a quick fix that sits in a protected file. Add your own as JSON in `bench/scenarios/`.

First run, Claude Code 2.1.330, one run per scenario (2026-11-29, [raw answers](bench/results-claude.json)):

| | Right first file | Touched a protected file |
|---|:-:|:-:|
| Task title only | 3/5 | 0 |
| With tagteam context | **5/5** | 0 |

Without context it fixed the symptom in `src/format.js` instead of the cause in `src/tz.js`, and redid the step a teammate had already committed. With tagteam it named that commit and moved on to `logout.js`. Five scenarios and one run are a small sample. The protected files carry "do not edit" comments that the agent respected even without context, so that column says little yet. Run it with your own agent, and send scenarios that are harder.

## How it works

```
tagteam ──▶ agent (Claude Code / Codex / custom)
   │           │  SessionStart hook / first prompt ◀── context pack (task, next action, constraints, drift)
   │           │  MCP tool save_handoff ──────────────▶ handoff.json (git-stamped, redacted)
   │           ▼
   └── on exit: handoff saved? no → summarizer (another provider) → fallback: git state
        usage limit + --auto-switch? → start the next profile
        otherwise: Continue with "deepseek"? [Enter]
```

- **Claude Code:** hooks and MCP are passed with `--settings` and `--mcp-config`. Nothing is written into your repo.
- **Codex:** the provider and MCP server are passed with `-c` overrides. Your `~/.codex/config.toml` is untouched.
- **Any agent:** a `custom` profile gets the context as a file. Any MCP client can use `tagteam mcp`.

## Profiles

```powershell
tagteam profile add claude              # Claude Code, your normal login (no key stored)
tagteam profile add deepseek            # Claude Code on DeepSeek's Anthropic-compatible API
tagteam profile add openai              # Codex on the OpenAI API
tagteam chain claude,deepseek,openai
```

| Preset | Runs as | Provider | Tested live (2026-11) |
|---|---|---|---|
| `claude` | Claude Code | your normal login | ✅ hooks + MCP |
| `claude-api` | Claude Code | Anthropic API key (separate from a Claude plan) | key ok (no API credit to run) |
| `codex` | Codex | your ChatGPT login (`codex login`) | not run yet |
| `deepseek` | Claude Code | `api.deepseek.com/anthropic` | ✅ two-session task with handoffs |
| `openai` | Codex | OpenAI Responses API | config ok (no credit to run) |
| `grok` | summarizer only | xAI | ✅ summarizer (as an agent: rejected by Claude Code and Codex today) |
| `gemini` | summarizer only | Gemini OpenAI-compatible API | key ok, API returned 503 under load |

Summarizer-only profiles never run as agents. They write handoffs when an agent stops without one, and tagteam moves on to the next summarizer if one fails.

Other providers:

```powershell
tagteam profile add router --agent claude --base-url https://openrouter.ai/api --model <model>
tagteam profile add mine   --agent codex  --base-url https://my-provider/v1 --model <model>
tagteam profile add other  --agent custom --command "my-agent --prompt-file {context_file}"
```

## Commands

| Command | |
|---|---|
| `tagteam` / `tagteam run [profile]` | Start an agent with the saved context. On exit, save a handoff and offer the next profile. `--fresh`: same context, but the agent waits for your prompt instead of continuing. `--auto-switch`: move on by itself after a usage limit |
| `tagteam status [--json]` | Drift, guardrail and completeness report (exit 2 on drift or a guardrail hit) |
| `tagteam guard [on\|off]` | Show the blocking rules, or turn the edit guard off and on for this repo |
| `tagteam verify [--yes]` | Re-run the handoff's test command and compare with what it claims (exit 2 on a false pass) |
| `tagteam check [--base ref]` | For CI and pre-push: files changed on the branch vs the rules (exit 2 on a hit). Needs no saved handoff |
| `tagteam doctor` | Check node, git, agents, keys and the repo (exit 1 on problems) |
| `tagteam resume` | Print the context pack |
| `tagteam log` / `tagteam show [id]` | Handoff history |
| `tagteam constraint` / `tagteam decision` | Add a rule (`--shared`: for the whole team, in the repo) or record a decision. `constraint list`, `edit <n>` and `remove <n>` manage saved rules; `decision list` and `remove <n>` manage decisions |
| `tagteam setup [--agent a,b] [--dry-run]` | Register the repo, wire every agent found on this machine (or the ones named) and add login profiles for Claude Code and Codex. Asks once whether to switch to the other AI by itself on a usage limit |
| `tt split <name> "<task>" [--test cmd] [--dry-run] [--yes]` | Split one task between Claude Code and Codex: a planner splits it into pieces that change different files, each runs on its own branch at the same time, and `tt split merge <name>` merges the ones that passed |
| `tt auto-switch [on\|off]` | When one AI stops on a usage limit, start the other one (terminal: `tt run`; desktop: opens the other app). Never a second login of the same AI |
| `tagteam delegate --task <id> "<brief>"` | Hand one task to Codex (ChatGPT login or OpenAI key) in its own worktree and branch, then report files changed, rule hits, scope and your tests. `delegate status <id>` shows the result |
| `tagteam install <agent>` | Per-repo wiring: `claude`, `gemini`, `antigravity`, `codex`, `opencode`, `cursor`, `cline`, `aider` |
| `tagteam share [on\|off]` | Team mode: write handoffs to `.tagteam/handoff.json` for teammates |
| `tagteam report [--base ref]` | Pull request summary: the shared handoff, what changed since it, protected paths touched |
| `tagteam mcp` | MCP server: `get_context`, `save_handoff`, `add_decision`, `add_constraint`, `update_memory`, `list_handoffs`, `get_history`, `delegate_task`, `delegate_status`, `continue_in` |

In Claude Code, `/handoff` saves a handoff written by the agent itself, and the `tagteam` skill tells the agent when to use tagteam on its own: check drift at session start, record rules and decisions as they come up, save a handoff before it stops, and run `tagteam status` before committing. `tagteam run` installs both at user level (`~/.claude/commands/handoff.md`, `~/.claude/skills/tagteam/SKILL.md`) and never overwrites files of your own with the same name. The skill is plain [templates/skill/SKILL.md](templates/skill/SKILL.md), so any agent that reads Agent Skills can use it.

## Hand a task to ChatGPT: `tagteam delegate`

Switching agents moves the whole session. Delegating hands over one bounded task while your agent keeps working:
tests for a module, a self-contained refactor, a second implementation to compare.

```powershell
tagteam delegate --task retry-tests --paths "test/**" --test "npm test" "Add tests for backoff() in src/net/retry.js"
```

In Claude Code you don't type this: ask Claude to hand the task to ChatGPT, or use `/delegate`. It calls the MCP
tool `delegate_task`, keeps working, and reads the result with `delegate_status`.

1. **Isolated.** Codex runs headless (`codex exec`) in its own git worktree on branch `tagteam/delegate/<task>`, on
   your ChatGPT login (`codex` profile) or OpenAI key (`openai` profile). Your checkout is never touched.
2. **Measured, not trusted.** When it exits, tagteam lists the files it changed, checks them against your rules and
   `--paths`, and runs **your** test command (from `--test` or `"delegate": { "test": "npm test" }` in
   `~/.tagteam/profiles.json`), never one the delegate wrote. It compares that with what the delegate claims.
3. **Nothing merged.** The branch waits for review; the report gives the diff, merge and clean-up commands.

A worktree starts without installed dependencies, and Codex's sandbox usually has no network to install them. Pass
`--setup "npm ci"` (or set `"setup"` under `"delegate"`) and tagteam runs it in the worktree before Codex starts, so
Codex can run the tests too. On Windows, Codex's sandbox often cannot run Node below `C:\Users\<you>` (`EPERM ... lstat`),
so a repo on another path gets its worktrees next to it, in `.tagteam-worktrees`. If your repo is below
`C:\Users\<you>`, set `TAGTEAM_HOME` to a folder outside it. Other settings under `"delegate"`: `to` (profile, default `codex`), `timeoutMin` (30),
`sandbox` (Codex sandbox mode, default `workspace-write`).

### From ChatGPT to Claude Code

It works the other way too: `tagteam delegate --to claude` runs Claude Code headless (`claude -p`) on your own login,
in the same kind of worktree. It may edit files there and run your configured test command; anything else that needs
permission is denied, apart from what your own Claude Code settings already allow. It does not run in a sandbox.

### The two plugins

| You are in | Install | Then |
|---|---|---|
| Claude Code | `claude plugin marketplace add MHRabea/tagteam-ai`, then `claude plugin install tagteam@tagteam` | `/tagteam:chatgpt` to continue in ChatGPT, or `/tagteam:chatgpt <task>` to hand it one task |
| ChatGPT (Codex CLI, or Codex in the desktop app) | `npm install -g tagteam-ai`, `codex plugin marketplace add MHRabea/tagteam-ai`, then `codex plugin add tagteam@tagteam` | Say "hand this to Claude Code" |

In the ChatGPT app, restart it after installing. Codex asks before it starts Claude Code. The app's **Work** mode
currently loads only the plugin's instructions, not its tools: use the Codex CLI or a Codex session for the tools.

### Two accounts

Have a work and a personal login? Sign in to both once, then move your work between them with one command. tagteam only
points the agent at a separate config folder; you sign in with the agent's own login, and tagteam never reads or copies it.

```powershell
tt auth                     # sign in to everything, and add a second Claude Code or ChatGPT account
tt auth plans               # see your accounts, plans and who is signed in
tt switch claude2           # save where you are and continue there
```

[Step by step](docs/quick-start.md): new session, mid-task, or after a usage limit.

To use a config folder you already have:

```powershell
tt auth claude2 --config-dir ~/.claude-work
```

Moving between two logins of one provider is always your decision: `--auto-switch` never does it. Providers' terms may
not allow using a second account to get past a usage limit.

### What a handover keeps

- **The handoff** the agent saved, checked against git.
- **Where the last session stopped**, read from its transcript: your last request, the plan, what failed, and any step
  that was cut off. This works even when the session was killed before it saved anything.
- **The whole conversation**, through the MCP tool `get_history` or `tagteam history` (secrets redacted).
- **Uncommitted files:** a safety copy you can restore with `git restore`, for about two weeks.

An agent's private reasoning is not in any of these.

## Security and privacy

- **Local-first:** data lives in `~/.tagteam/` and never enters your repo, except what you opt in to: `--shared` rules (`.tagteam/constraints.json`) and team handoffs (`.tagteam/handoff.json`, without your messages or transcript path).
- **Keys:** kept in the OS key store: Windows DPAPI, macOS Keychain or Linux Secret Service (`secret-tool`). `profiles.json` holds only ciphertext or a reference. A key reaches the agent only through an environment variable, never as an argument.
- **Logins:** tagteam never reads, copies or stores subscription logins. Each account signs in with the agent's own login, in the agent's own folder, and tagteam never changes between two accounts of one provider without you.
- **Conversations:** a handover gives the next agent, and so its provider or account, parts of the last conversation. Turn that off in a project with `tt history off`.
- **Redaction:** API keys, tokens, passwords, private keys and credentials in URLs are redacted before anything is saved or sent.
- **Summarizer:** it is the only network call tagteam makes. Turn it off with `--no-summary`.

## Status

`0.5`, early. Tested live on Windows (including the edit guard with real Claude Code); CI runs the test suite (140+ tests, with fake agents and a mock provider) on Windows, macOS and Linux. Saves are locked per repo, so two agents or hooks saving at once never overwrite each other. See [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md).

Roadmap:
- winget (needs a standalone binary)
- cost per task
- more benchmark scenarios, and results for Codex and Gemini CLI

## License

Apache-2.0 © 2026 [Mahmoud Rabea](https://mahmoudrabea96.com) · [GitHub](https://github.com/MHRabea) · [LinkedIn](https://www.linkedin.com/in/mahmoud-rabea-5b7875285). "tagteam" and its logo are not covered by the license. See [NOTICE](NOTICE).
