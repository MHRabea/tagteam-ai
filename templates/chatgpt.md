---
description: Hand this work to ChatGPT (Codex) or another account, to carry on there or to do one task while you keep working
---

The user wants to hand work to ChatGPT (Codex) with tagteam. Decide which of the two they mean from the text at the end:

- **A task is described** ("write tests for billing"): hand over that one task and keep working here. Call the `delegate_task` tool of the `tagteam` MCP server with `to: "codex"`, a self-contained `brief`, a short `task_id` and, when it should stay in one area, `allowed_paths`. Later call `delegate_status`, tell the user what it reports, and review the branch. Never merge it without their go-ahead.
- **No task, or "continue there"**: move the whole session. First call `save_handoff` with what really happened: completed work, where it stopped, the next action and the real test result. Then call `continue_in` with `to: "codex"`. For the Codex or ChatGPT desktop app include `destination: "desktop"`, relay the folder and model check and fallback prompt, and stop editing. If MCP is unavailable after saving, use `tt app codex` with the same task.

An explicit app or terminal handoff takes priority even if the user describes the next task. Pass `destination: "terminal"` when they request a terminal. Omit destination when unspecified so tagteam uses the checkout preference. Named accounts like `codex2` are terminal profiles. Desktop uses the account selected in the app.

If the text is ambiguous, ask which one. If the MCP tools are missing, use `tagteam delegate --to codex --task <id> "<brief>"`, or `tagteam capture --json` and then `tagteam run codex --latest`.

$ARGUMENTS
