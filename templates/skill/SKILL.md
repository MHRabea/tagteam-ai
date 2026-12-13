---
name: tagteam
description: Session continuity for coding work with tagteam. Use at the start of a session in a repo that has tagteam context, when the user states a rule or makes a design decision worth keeping, before you stop or when the context is getting long, before committing, and whenever the user mentions a handoff, switching agents, continuing earlier work, or tagteam.
---

# tagteam: keep the work continuous across sessions and agents

tagteam saves a structured, git-verified handoff per repo so the next session (this agent or another one: Claude Code, Codex, DeepSeek, ...) continues without re-explaining. Its MCP server is named `tagteam`; the same actions exist on the `tagteam` CLI.

## At the start of a session

- The SessionStart hook usually injects a "Session context (tagteam)" block. If it is missing, call the `get_context` tool (or run `tagteam resume`).
- **Continue from exactly where it stopped.** "Where the last session stopped" gives the user's last request, the plan and any step that was cut off; check whether that step finished before you repeat it. If something you need is missing, call `get_history` before you ask the user to explain again.
- **Drift first.** If the context lists drift ("new commits since the handoff", "uncommitted changes differ"), read the changed files before trusting the handoff. Tell the user what changed.
- **Constraints are binding.** Never break a listed constraint. If a constraint names paths, do not edit those files without the user's explicit go-ahead. If tagteam blocks an edit, do not work around it (shell commands, copies, renames): tell the user which rule blocked it and ask.
- If the context says the test result "has not been re-run", run the tests before relying on it.
- Start from the handoff's **Next action** unless the user asks for something else.

## While working

- The user states a lasting rule ("don't touch the gateway", "no new dependencies"): call `add_constraint` with the rule and, when it protects specific files, `paths` globs. Pass `shared: true` only when the user wants the rule for the whole team: it goes into `.tagteam/constraints.json` in the repo, where teammates and CI (`tagteam check`) see it.
- You and the user settle a design choice: call `add_decision` with the decision and why.
- Stable facts about the project (architecture, conventions, how to run things) belong in `update_memory`, not in a handoff.
- After a meaningful milestone, save a structured handoff using the selected task ID. Record external findings in `evidence` with their status, date, and source.

## Before you stop, and when the context gets long

Call `save_handoff`. Fill it from what actually happened, not from plans:

- `task`: title, goal, acceptance criteria.
- `completed`: finished steps, naming files and functions.
- `in_progress`: what is started and where it stopped.
- `next_action`: ONE concrete step someone can start without reading this session.
- `known_issues`: failing tests by name, errors quoted exactly, open questions.
- `tests`: the last command you ran and its real result (`pass`, `fail`, or `not_run`).
- `pending_checks`: each check still to run before the work can be trusted, with why it has not run (`{ check, why }`). A pass only covers what ran, so list these even when tests pass.

If `save_handoff` answers with "Gaps the next agent will hit", fill in the ones you know and save again. Never invent progress or test results. Save a handoff before a long-running or risky step too: if the session dies, the next agent starts from there.

## Handing a task to another agent

When the user asks to hand part of the work to another agent (ChatGPT/Codex, or Claude Code), or agrees when you offer, call `delegate_task` with `to` (`codex` or `claude`), a self-contained `brief`, a short `task_id` and, when the task should stay in one area, `allowed_paths`. It runs on its own branch in its own worktree, so keep working. Call `delegate_status` for the result, tell the user what it reports (files changed, rule hits, out-of-scope files, test result), and review the branch's diff before suggesting a merge. Never merge it without the user's go-ahead. Good tasks to hand off are independent and checkable: tests for a module, a self-contained refactor, a second implementation to compare.

To move the whole session instead, call `save_handoff` and then `continue_in`: it opens the other agent on that handoff. Stop editing afterwards. "Hand this to Codex", "hand this to ChatGPT", "continue in Codex" and "hand this to Claude" all mean this: use `to: "codex"` or `to: "claude"` and omit `destination`, so tagteam opens the desktop app when this session runs in one and a terminal otherwise.
For a desktop app request, pass `destination: "desktop"` and `to: "codex"` or `to: "claude"`. Relay the project and model check and fallback prompt.
For a terminal request, pass `destination: "terminal"`. Omit destination when unspecified to use the checkout preference.

## Split one task between Claude Code and Codex

When the user asks to split a task between Claude and Codex, or to have both work on it at once:

1. The user's changes must be committed first: both agents start from the last commit.
2. Run `tagteam split <short-name> "<the task>" --yes` in a terminal, with `--test "<test command>"` when the repo has one. It takes several minutes and uses both accounts, so run it in the background if your shell has a time limit.
3. Tell the user what each piece reports (files changed, rule hits, test result). Run `tagteam split merge <short-name>` only after the user says to merge.

## Before committing

Run `tagteam status` (or `tagteam check --base main` to check the whole branch against the constraints). Exit code 2 means drift or a guardrail hit: show the user the warnings and do not commit files that break a constraint without their go-ahead.

## Without the MCP server

Pipe the same JSON to the CLI: `tagteam capture --json --agent <your-name>`. `tagteam log` lists handoffs and `tagteam show` prints the latest.
