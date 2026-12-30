# Changelog

## Unreleased

- **`tt dashboard`:** a local, read-only page with every repo tagteam knows: what needs you, which agents are working,
  and each repo's task, next step, test status and recent sessions.

## 0.9.10 (2026-12-29)

- **`tagteam run --fresh`:** start an agent with the same saved context, but let it wait for your prompt instead of
  continuing the last task. Works with `--latest`, `--task` and `tt switch` too. If tagteam then moves on to another
  agent, that one continues the work as usual. For Codex the context goes in as `developer_instructions`; if your own
  Codex config sets those, tagteam leaves them alone and tells you.

## 0.9.9 (2026-12-21)

- **The guard fails closed.** If tagteam's guard hook crashes or can't read the request, it now blocks the action
  and says why, instead of letting it through unchecked. `TAGTEAM_GUARD=off` lets actions through until it is fixed.
  Every other hook still fails open, so a tagteam bug never stops a session. (#7)
- **Antigravity on Windows:** `tagteam install antigravity` writes hooks that call `tagteam.cmd`, because Windows
  PowerShell 5.1 refuses npm's `tagteam.ps1` shim under the default execution policy. Run the install again to
  update an existing repo. (#8)
- **Nightly:** an unpaid Google billing account is a warning, not a failure, like an account out of credit.

## 0.9.8 (2026-12-16)

- **Handoffs queued in a sandbox are restored in the same checkout.** When a session can't write tagteam's data folder
  (Codex Work mode in the ChatGPT app), its handoff waits in a git-ignored folder in the repo. The next CLI or MCP
  session that can write imports it, keeps its ID, and checks the write before removing the queued copy. Private
  decisions, rules and memory updates can wait there too. `tagteam sync --status` shows where handoffs are stored,
  what is waiting, and the last import. Verified live: a Codex Work mode → Claude Code → Work mode round trip kept the
  handoff ID, task and context.
- **A narrower test run no longer clears the stale warning for the full suite.** tagteam keeps the latest run of each
  of the 32 most recent distinct test commands, and a handoff's test result is matched to its exact command, flags
  and arguments included, so `npm test -- calc` can't stand in for `npm test`.
- **Two saves starting the in-repo queue at once no longer clash.** On Windows the second could read the queue's
  `.gitignore` before the first finished writing it, and refuse to save. It is now written whole and renamed into place.
- **Known issue:** in Work mode the agent still can't see tagteam's MCP tools, and writes to tagteam's data folder fail
  with EPERM. Use the CLI there (`tagteam resume`, `tagteam capture --json`); saves are queued in the repo and imported
  as above.

## 0.9.7 (2026-12-15)

- **A test result older than the code is flagged.** An agent may run the tests, edit more, then save a handoff with
  the old result, so "fail" can fail for a different reason and "pass" may no longer hold. tagteam's guard hook
  (Claude Code, Gemini CLI, Antigravity) now notes the code each test run sees. When files changed after the run a
  handoff's result came from, the next agent, `tt status` and `tt status --json` (`tests_stale`) say so and list the
  files, and `tt verify` warns when the same result now comes from different code. Codex and other agents without a
  pre-command hook are not covered yet.

## 0.9.6 (2026-12-14)

- **OpenCode saves by itself.** `tagteam install opencode` now adds a small OpenCode plugin
  (`.opencode/plugins/tagteam.js`). It saves a tagteam checkpoint after each tool call that can change files and when
  a turn ends, with no model call, and before compaction it adds tagteam's task, next step and rules to the compaction
  prompt. Tested live with OpenCode 1.19.6 on DeepSeek.
- **`tt profile list`** shows an API-key profile's endpoint instead of "native login".
- **Nightly:** a provider account out of credit is a warning, not a failure.

## 0.9.5 (2026-12-13)

- **Agents save after each step that changes files**, not only before they stop. A usage limit can end a session
  without warning, and Codex Work mode in the ChatGPT app runs no tagteam hooks, so this keeps its notes at most one
  step behind. The rule is in the `AGENTS.md` block and in the desktop handoff draft.
- **The plugins know `tt split`.** "Split this between Claude and Codex" runs it, and the merge waits for your go-ahead.
- **README: the simple guide is rewritten** in plain steps, one command per box, including what to do when an agent
  stops on a limit and what Work mode can't save.

## 0.9.4 (2026-12-13)

- **"Hand this to Codex" (or Claude) picks the app by itself.** With no `tt destination` preference, a handoff from a
  session in a desktop app opens the other desktop app, and one from a terminal opens a terminal. `tt destination ...
  auto` goes back to this after setting a preference.
- **A setup check at the start of each session.** The agent hears up front when an account is signed out or Codex
  hasn't trusted this repo's tagteam hooks, with the command that fixes it, instead of the handoff failing later.
  Sign-in status is cached and refreshed in the background, so the session start stays fast.
- **`tagteam setup` asks once about auto-switch**, and `tt auto-switch on|off` changes it. It only ever starts the other
  AI, never a second login of the same one.
- **Desktop auto-switch.** When a session in the Claude desktop app stops on a usage limit and auto-switch is on,
  tagteam opens the Codex desktop app on the handoff, once per session. You check the draft and press Send.
- **`tt split`: one task, both AIs at once.** A planner agent (read-only) splits the task into pieces that change
  different files. Each piece goes to Claude Code or Codex in turn, in its own worktree and branch, limited to its own
  files, with your test command run by tagteam. `tt split merge <name>` merges the pieces that passed and stops at the
  first conflict. Pieces never go to two logins of the same AI.

## 0.9.3 (2026-12-13)

- **Desktop drafts ask the agent to save its own handoff.** In Codex Work mode the conversation runs on ChatGPT's
  servers with a local executor for commands, so tagteam's hooks never fire and no transcript is written locally. A
  live test finished the task but left no handoff. The `tt app codex|claude` draft now ends by asking the agent to
  call `save_handoff`, or pipe JSON to `tagteam capture --json`, before it stops.
- **Saves from a sandbox that blocks tagteam's data folder are queued in the repo.** Work mode lets the agent write only
  inside the project, so the save failed with EPERM and the agent put the handoff in a folder tagteam never reads. Now
  the save goes to `.tagteam/inbox`, which has its own `.gitignore`, and the next tagteam run that can write moves it
  into place, decisions and constraints included.

## 0.9.2 (2026-12-13)

- Open a local continuation draft in Codex or Claude Code with `tt app codex` or `tt app claude`. The draft names the exact saved handoff and asks the agent to verify the checkout before continuing. Check the folder and model before sending.
- Set a per-checkout preference with `tt destination codex desktop` or `tt destination claude desktop`. Explicit MCP destinations override preferences. Terminal profiles remain the default.

## 0.9.1 (2026-12-13)

- **A long session's conversation no longer leaks into another repo.** The check from 0.8.2 read only the first
  256 KB of a transcript to find the folder the session started in. Claude Code can write hundreds of KB of metadata
  first, and when the folder was not found the conversation was saved anyway. tagteam now reads on (up to 16 MB), and
  if it still cannot tell, it saves git state only.
- **Codex's reviewer runs are not taken for the session.** Codex starts a "guardian" sub-agent to review risky
  commands; tagteam no longer attaches that transcript to a Codex handoff.

## 0.9.0 (2026-12-13)

- **After compaction, the agent is told what its summary left out.** Claude Code writes the compaction summary just
  after the session restarts, so on the next message tagteam reads it and lists the rules, open plan steps and
  unfinished checks it does not mention (nothing, if it kept them all). Right after compaction the context says it is
  the same session going on, with its last request, plan, changed files and failures, instead of "where the last
  session stopped" and "cut off during". Codex encrypts its summary, so there the rules and checks are shown as usual.
- **Reworded checks are recognized.** "Run the calculator tests on Node 18" and "Run npm test on Node 18" count as the
  same check, so saving a handoff no longer warns that the first was dropped.

## 0.8.4 (2026-12-12)

- **Redaction no longer hides ordinary words.** "per-token rate limit" was saved as "per-token [REDACTED] limit", and
  "id-token: write" lost the permission it named. A flag like `--token` must now start a word, and plain setting
  words (write, read, none, true, false, null and a few more) are kept. Real values are still hidden.
- **`get_context` in the middle of a session shows the previous session.** An automatic save during the current
  session made "Where the last session stopped" describe the current one, as if it had been cut off.
- **Background-task notifications are no longer listed as the user's messages.**
- **Reworded checks are not reported as dropped.** After `save_handoff`, a check listed again in longer words
  ("Hosted CI" as "Hosted CI for PRs #74-#76") no longer triggers the "also listed these" reminder.

## 0.8.3 (2026-12-12)

- **A Claude Code delegate can save its handoff again.** When tagteam is installed as the Claude Code plugin, its tools
  have the plugin's names, and `tagteam delegate --to claude` only allowed the standalone names, so the delegate's
  `save_handoff` call was refused. Both names are allowed now.
- **The delegate report shows only the delegate's own handoff.** If the delegate saved none, the report used an
  automatic checkpoint from its session, which repeated the brief as "Delegate's next step". Now it says the delegate
  saved no handoff of its own.

## 0.8.2 (2026-12-12)

- **A conversation stays with its own project.** When an agent session started in one folder and then ran commands
  in another repo, tagteam's automatic save could store that session's recent messages as the other repo's handoff,
  and the next agent there would see them. Now a session's conversation is saved only for the repo it started in
  (or one you attached it to with `tagteam attach`); elsewhere only the git state is saved.
- The README says the ChatGPT app's Work mode loads the plugin's instructions but not its tools.

## 0.8.1 (2026-12-12)

- **`tagteam decision list` lists your decisions.** It used to save a new decision named "list". `tagteam decision
  remove <n>` deletes one, and `--json` prints them for scripts.

## 0.8.0 (2026-12-11)

- **`tagteam delegate`: hand one task to ChatGPT.** Codex runs headless on your ChatGPT login or OpenAI key, in its
  own git worktree and branch, while your agent keeps working. tagteam then reports the files it changed, rule
  hits, files outside `--paths` and the result of your own test command, compared with what the delegate claims.
  `--setup "npm ci"` installs dependencies in the worktree first. Nothing is merged. Agents start it
  themselves through the new MCP tools `delegate_task` and `delegate_status`, or the `/delegate` command in Claude Code.
- **A plugin for each side.** The Claude Code plugin gains `/tagteam:chatgpt`, and there is now a plugin for ChatGPT
  (Codex) that hands work to Claude Code. `tagteam delegate --to claude` runs Claude Code as the delegate, and the new
  MCP tool `continue_in` opens the other agent on your latest handoff.
- **Continue exactly where it stopped.** The context now says what you last asked, the plan, what failed and which step
  was cut off, read from the session's own transcript, so a session that died without saving loses nothing it had
  written down. `get_history` (MCP) and `tagteam history` show the whole conversation. Handovers keep a safety copy of
  uncommitted files, and a new handoff reminds the agent of open checks it left out.
- **Second accounts.** `tagteam auth` signs in to all your Claude Code and ChatGPT accounts once, and `tagteam switch
  claude2` saves your place and continues on another one. `--auto-switch` never moves between two logins of the same provider.
- **Step-by-step guide.** `tt guide` covers two accounts, a new session, switching mid-task and a usage limit.
  `tt auth claude`, `tt auth chatgpt` and `tt auth plans` set up and show your accounts.
- **Privacy and security.** `tt history off` keeps conversations out of handoffs. Redaction also covers secrets in
  commands and quoted text. Data folders are private to your user on macOS and Linux, a handoff that comes with a repo
  cannot name local files, and an account's config folder cannot sit inside a repo.
- **One less setup step.** `tagteam setup` now adds `claude` and `codex` profiles on your own logins when it finds
  those agents, so `tagteam profile add` is only needed for API keys and other providers.

## 0.7.2 (2026-12-05)

- **Change and remove rules.** `tagteam constraint list` numbers every rule, shared and local, and says which
  files each one blocks. `tagteam constraint edit <n>` changes the text, paths or enforcement (`--no-paths` keeps a
  rule as a reminder and stops it blocking files), and `tagteam constraint remove <n>` deletes one. Before this a
  rule could only be added, so a wrong one meant editing JSON by hand.
- **Rules that block files say so.** Adding a rule with paths now prints which files agents can no longer edit,
  and the MCP tool tells agents to leave paths off rules about content. An agent had protected its own
  `HANDOFF.md` and `docs/**` with a "no secrets in handoffs" rule and then could not update them.
- When the guard blocks an edit, its message now gives the agent the exact commands to pass on to the user.

## 0.7.1 (2026-12-03)

- **Rules no longer pile up.** Agents restate the project's rules in their own words each time they save a
  handoff, and only exact repeats were skipped, so one repo collected about 20 copies of three rules. A rule is now
  a duplicate when its text matches ignoring case and punctuation, when it protects the same paths with the same
  enforcement, or when nearly all its words are already in a saved rule. A more detailed restatement replaces the
  shorter one. Duplicates already saved are collapsed when rules are read.

## 0.7.0 (2026-12-03)

- Use `tt session list` to find recent checkpoints by number, local time and next action. Select by row, task name or ID. Restore the newest checkpoint with `tt restore`, or continue the newest task in a separate PowerShell window.
- Keep named handoffs separate in one checkout. Select the checkout with `--repo`, recover recent messages from a known local session with `tt save --transcript`, and reopen an exact checkpoint in its own task.
- Capture local checkpoints on prompt submission, after a turn, before compaction and on session end with supported Claude Code and Codex hooks. Structured handoffs can carry evidence with a reference, date and verification status.
- Updated the locked Windows process-launch dependency `cross-spawn` to 7.1.2 and added a production dependency audit to the release workflow.
- Added a beginner [Windows user guide](docs/user-guide.md) with setup, recovery and continuation steps.

## 0.6.1 (2026-12-03)

- **The plugin's MCP server failed in folders that are not git repos.** The plugin starts it in every folder
  Claude Code opens, and it exited outside a repo, so those sessions showed "failed to connect". It now starts
  everywhere, and outside a repo its tools say that tagteam works per git repository.

## 0.6.0 (2026-12-03)

- **`tagteam setup`.** One command per repo: registers it and wires every agent found on this machine (a command
  on PATH, or its config folder in your home or the repo). `--agent claude,codex` names them, `--dry-run` shows
  what it would do. Gemini CLI and Antigravity, which share `~/.gemini`, are told apart.
- **Claude Code plugin.** `/plugin install tagteam --marketplace MHRabea/tagteam` gives Claude Code the hooks,
  the MCP server, the skill and `/tagteam:handoff` in every repo, with no per-repo setup. The repo is its own
  marketplace. Where a repo already runs tagteam's hooks (`tagteam install claude`) or the session was started by
  `tagteam run`, the plugin's hooks do nothing, so the context is not injected twice. Tested with real Claude Code
  2.1.330: the context is injected and an edit to a protected path is blocked.

## 0.5.3 (2026-12-01)

- **The session context now fits Claude Code's hook output limit.** Claude Code passes at most 10,000
  characters of a hook's output to the model; past that it shows only a ~2 KB preview, so a large project
  memory or a long handoff arrived cut, and the next step could be lost. The context pack now stays under 9,000
  characters: warnings, rules, pending checks and the next action are kept whole, long handoff lists keep their
  latest 10 items, and project memory and decisions are cut first. A note says what was shortened. The MCP
  `get_context` tool still returns everything. Pointed out in a post about the CFQM plugin.

## 0.5.2 (2026-12-01)

Two gaps found by Filopateer Rizk while testing.

- **A pull request could loosen a rule and break it in the same change.** `tagteam check` and the GitHub Action
  read the shared rules from the branch itself. They now read them from where the branch left the base, so the
  base's rules always apply. A branch that removes a rule, narrows its paths or makes it warn-only is flagged as a
  violation of its own: changing the repo's rules needs its own review. New rules a branch adds still apply.
- **Edits to untracked files were not drift.** The drift check hashed the tracked diff and the list of changed
  files, but not the contents of files that were never committed. Their contents are now part of the hash (files
  over 1 MB, or past the first 500, by size and modification time), so editing a new file after the handoff warns
  the next agent.

## 0.5.1 (2026-11-29)

- **Antigravity.** `tagteam install antigravity` wires the CLI (`agy`), the App and the IDE, which share
  `.agents/hooks.json`, `.agents/mcp_config.json` and `AGENTS.md`. The context is injected at session start, the
  edit guard covers `write_to_file`, `replace_file_content`, `multi_replace_file_content` and `run_command`
  (Antigravity blocks with a JSON `decision`, not an exit code), and the git state is saved after every turn,
  including one cut short by a usage limit. Built from Antigravity's hook docs; not yet run against a live agy.
- Auto saves skip a handoff identical to the last auto save (same HEAD, diff and branch), so hooks that fire
  every turn do not fill the history.

## 0.5.0 (2026-11-29)

- **Four more agents.** `tagteam install gemini|opencode|cline|aider`. Gemini CLI gets the full set: context at
  session start, auto-saves on compress and exit, MCP, and the edit guard on `write_file`, `replace` and
  `run_shell_command` (its hook protocol matches Claude Code's). OpenCode gets `AGENTS.md` and MCP in
  `opencode.json`; Cline a `.clinerules/` file; Aider a `CONVENTIONS.md` block loaded through `.aider.conf.yml`.
- **Team handoffs.** `tagteam share on` also writes every agent handoff to `.tagteam/handoff.json`, without your
  messages, transcript path or session id. A teammate who pulls continues from it; the newer of the local and the
  shared handoff wins.
- **Pull request comment.** `tagteam report` and the action's `comment: true` post one comment per PR (updated on
  each push) with the shared handoff, what changed since it and any protected path touched.
- **`tagteam status --json`** for editors and scripts, and a **VS Code extension** (`vscode/`) that shows in the
  status bar whether the handoff is fresh, stale or breaking a rule.
- **Homebrew and Scoop.** Formula and manifest in this repo, generated per release by `npm run packaging` and
  installed on real macOS and Windows runners in CI.
- **Benchmark.** `bench/run.mjs` measures whether the next agent continues from the right step, with and without
  the tagteam context, on five scenarios (Claude Code, Codex, Gemini CLI).
- **Pending checks.** A handoff can list checks that never ran, each with why (`pending_checks`). They are shown
  at the top of the next agent's context, in `tagteam show`, in the PR comment and in VS Code, and a handoff that
  says "tests: pass" while checks are pending is flagged, so a pass cannot read as "verified". Suggested by
  M.Saleh Mohammad Khani.
- An Arabic README.
- The guard also protects `.gemini/settings.json`, which runs the Gemini hook.

## 0.4.0 (2026-11-29)

- **The guard now covers shell commands.** The `PreToolUse` hook also runs on Claude Code's Bash and PowerShell
  tools and blocks the common ways a command writes, moves or deletes a protected file: redirections, `tee`,
  `sed -i`, `perl -i`, `rm`, `mv`, `cp`, `dd of=`, `git checkout --` / `restore` / `rm`, and PowerShell's
  `Set-Content`, `Out-File`, `Remove-Item` and friends. A folder that holds protected files (`rm -rf src`) or a
  glob that reaches them counts too; heredoc bodies and input redirections do not, and `cd` is followed.
  Tested with real Claude Code. Run `tagteam install claude` again in a repo to pick up the new hook matcher.

## 0.3.3 (2026-11-29)

Security: the edit guard could be bypassed. Found in a review.

- **Letter case.** On Windows and macOS, `SRC/Payments/gateway.js` is the same file as `src/payments/gateway.js`,
  but did not match the rule `src/payments/**`. Matching now ignores case on those systems.
- **Symlinks.** A symlinked folder inside the repo could reach a protected path. The guard now resolves the real
  path, including for files that do not exist yet.
- **The agent could switch the guard off.** `tagteam guard off` now refuses to run without a terminal (agents run
  commands without one), and the block message no longer names it. While a rule is active, agents also cannot
  edit tagteam's own rules and settings, the repo's `.tagteam/` folder, or the `.claude/settings*.json` that
  runs the hook.

## 0.3.2 (2026-11-29)

- `tagteam --version` (and `-v`) prints the installed version. An unknown flag now prints one readable line
  instead of a Node stack trace, and still never fails an agent hook.

## 0.3.1 (2026-11-28)

Fixes found by a live end-to-end run: real Claude Code → real Codex 0.172 → real Claude Code on one task.

- **Claude Code did not start when a handoff with a task existed.** The start prompt came right after
  `--mcp-config <file>`, which takes several files in Claude Code 2.1.330, so the prompt was read as a config
  path. The prompt now comes first.
- **Codex could not save handoffs non-interactively.** tagteam now passes
  `mcp_servers.tagteam.default_tools_approval_mode="approve"` for its own MCP server (its tools only write
  tagteam's data), so `codex exec` no longer rejects `save_handoff`, and interactive Codex does not ask each time.
- **`tagteam verify` no longer reports a false FAIL** for a command that could not run. A PowerShell-style
  command (`$env:X = ...; npm test`, as Codex writes on Windows) runs in PowerShell; a command the shell cannot
  find is reported as "could not run, nothing proven" (exit 1), not as a failing test (exit 2).
- The handoff's `tests.command` asks agents for a command runnable from the repo root.
- `/handoff` copies installed under the pre-rename name (`acm`) are updated.

## 0.3.0 (2026-11-28)

- **Edit guard (prevention).** A Claude Code `PreToolUse` hook (`tagteam guard --hook`, wired by `tagteam run`
  and `tagteam install claude`) refuses Edit/Write/MultiEdit/NotebookEdit calls on paths a constraint protects
  and tells the agent why. Tested with real Claude Code: the file is untouched and the agent asks the user.
  Shell writes and agents without hooks are still caught by `status`, `check` and the GitHub Action.
  **Behaviour change:** existing path constraints now block edits in Claude Code. Use `--warn-only` for a rule
  that should only warn, or `tagteam guard off` to pause the guard in a repo.
- **`tagteam verify`.** Re-runs the handoff's test command (after showing it and asking, or with `--yes`),
  compares with the claimed result, and exits 2 on a false "pass". The next agent's context shows the re-run
  result, and labels an unverified result as a claim.
- `tagteam guard [on|off]` lists blocking and warn-only rules; `tagteam constraint --warn-only`.
- 109 tests.

## 0.2.0 (2026-11-28)

- **Auto-switch on a usage limit.** `tagteam --auto-switch` (or `"autoSwitch": true` in `profiles.json`)
  starts the next profile by itself when the session ended on a usage or rate limit. The limit is read from
  the end of the agent's own transcript (Claude Code limit and API-error messages, Codex error events), so a
  chat about rate limits never triggers it. Each profile is auto-skipped at most once per run. Without the
  flag, tagteam now says when a session ended on a limit and still asks.
- **Handoff check.** Handoffs are checked for a task, one concrete next action, test status and progress.
  The MCP `save_handoff` tool returns the gaps to the agent so it can save again; the context pack and
  `tagteam status` list remaining gaps. Advisory: it never changes an exit code.
- **Team rules.** `tagteam constraint ... --shared` (and `add_constraint` with `shared: true`) saves the rule
  in `.tagteam/constraints.json` in the repo, so every teammate's agent and CI get it. Local and shared
  rules are merged; this is the only file tagteam writes in a repo, and only when asked.
- **`tagteam check [--base ref]`** for CI and pre-push: files changed on the branch against the rules, exit 2
  on a hit, GitHub annotations under Actions. Needs no saved handoff.
- **GitHub Action** (`uses: MHRabea/tagteam@v0.2.0`): fails a pull request that touches a protected path.
- README leads with the full loop; 100 tests.

## 0.1.5 (2026-11-26)

- New `tagteam` Agent Skill: tells Claude Code when to read the context, record constraints and decisions,
  save a handoff, and run `tagteam status` before committing. `tagteam run` installs it at
  `~/.claude/skills/tagteam/SKILL.md`; `tagteam install claude` puts it in the repo's `.claude/skills/`.
- Tests never write to the real `~/.claude`.

## 0.1.4 (2026-11-26)

- Ready for the official MCP Registry: `server.json` and `mcpName` (`io.github.MHRabea/tagteam`).
  Clients can run the server with `npx -y tagteam-ai mcp`.
- The MCP server reports the package version instead of a fixed `0.1.0`.

## 0.1.3 (2026-11-26)

The changes listed under 0.1.1. First release published from GitHub Actions through npm trusted
publishing, with provenance. 0.1.1 and 0.1.2 were tagged but never reached npm (the release workflow's
npm was too old, then the trusted publisher was not yet set up).

## 0.1.2 (not published)

## 0.1.1 (not published)

- The summarizer no longer turns its own instructions, or a pasted credential, into project
  constraints, decisions or next steps.
- `tagteam profile list` shows the API endpoint of summarizer-only profiles.
- README: 30-second demo GIF.
- First release published from GitHub Actions with npm provenance.

## 0.1.0 (2026-11-26)

First release.

- `tagteam run`: start Claude Code, Codex or any command with the saved context; on exit make sure a
  handoff exists (agent-written, summarizer-written or git state) and offer the next profile.
- Git-verified handoffs with drift detection, path-bound guardrails, and redaction.
- Profiles and presets: `claude`, `claude-api`, `codex`, `deepseek`, `openai`, and the
  summarizer-only `grok` and `gemini`.
- Keys in the OS key store: DPAPI (Windows), Keychain (macOS), Secret Service (Linux).
- Saves are locked per repo, so parallel agents and hooks never overwrite each other.
- Handoff files carry a format version (`schema`), so later releases can migrate them.
- `tagteam doctor` checks node, git, agents, keys and the repo.
- Redaction covers xAI, Google/Gemini, Stripe, GitLab, npm, Hugging Face, SendGrid, Slack webhooks,
  Basic auth, `x-api-key` headers, JSON/JS `"apiKey": "..."` and Azure connection strings.
- Tests: the full `run` loop against fake Claude Code and Codex binaries (real hooks, real MCP) and a
  mock provider (429, 401, 503, malformed JSON, timeouts); a redaction corpus; `npm run contract`
  checks the installed agents still accept tagteam's flags. A nightly workflow runs it on the
  latest agent releases.
- MCP server with `get_context`, `save_handoff`, `add_decision`, `add_constraint`,
  `update_memory`, `list_handoffs`.
