---
description: Hand one bounded task to Codex (ChatGPT) in its own branch, then review what it did
---

Hand the task below to another agent with tagteam. Call the `delegate_task` tool of the `tagteam` MCP server:

- `brief`: what to do, the files involved and what "done" means. The delegate sees the repo and its tagteam rules, not this conversation, so include what it needs.
- `task_id`: a short name such as `retry-tests`; the work lands on branch `tagteam/delegate/<task_id>`.
- `allowed_paths`: globs it may change (for example `["test/**"]`) when the task should stay in one area.

It returns at once and works in its own git worktree, so keep working here. When you need the result, call `delegate_status` with the same `task_id`. Tell the user what it reports: files changed, rule hits, files outside the allowed paths and the test result. Review the branch's diff before suggesting a merge, and never merge it without the user's go-ahead.

If the MCP tool is not available, run `tagteam delegate --task <task_id> "<brief>"` with Bash instead (it waits until the delegate finishes).

$ARGUMENTS
