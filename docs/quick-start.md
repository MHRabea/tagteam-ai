# Quick start: your accounts, step by step

Read this any time with `tt guide`. Every step uses `tt`; you never need another login command.

You need Node.js 20 or later, Git, and Claude Code and/or Codex (ChatGPT) installed.
Your project must be a Git folder. If it is not one yet, run `git init` in it once.

## 1. Set up (once)

Install tagteam:

    npm i -g tagteam-ai

Then sign in. Pick the line that fits you:

| You have | Run |
|---|---|
| Two Claude accounts | `tt auth claude` |
| Two ChatGPT (OpenAI) accounts | `tt auth chatgpt` |
| Claude and ChatGPT | `tt auth` |

1. tagteam asks "Add a second account?". Type `y` if you have one, or press Enter if not.
2. Your browser opens once for each account that is not signed in yet.
   **Look at which account the browser shows.** It often remembers the first one: sign out there and choose the other.
3. tagteam shows your accounts. All of them should say `signed in`.

To see this list again: `tt auth plans`

Your accounts now have these names:

| Account | Name |
|---|---|
| First Claude account | `claude` |
| Second Claude account | `claude2` |
| First ChatGPT account | `codex` |
| Second ChatGPT account | `codex2` |

The steps below use `claude` and `claude2`. With ChatGPT, use `codex` and `codex2` instead.

## 2. Start a new session

1. Open a terminal in your project folder.
2. Run:

       tt run claude

3. Work as usual. tagteam saves your place as you go.

## 3. Switch in the middle of your work

1. Tell the agent: `Save a tagteam handoff`
2. Close it: type `/exit`
3. Run:

       tt switch claude2

The other account opens in the same project and continues from your last step.

## 4. You hit a usage limit

You do not need to save anything: tagteam does it for you.

1. Close the agent: type `/exit`
2. If tagteam asks what to continue with, type `n`.
3. Choose one:

| You want to | Run |
|---|---|
| Continue with the other AI | `tt switch chatgpt` or `tt switch claude` |
| Wait for the limit to reset, then continue | `tt switch claude` |
| Continue on your other account | `tt switch claude2` |

Switching between two accounts of the same company is always your choice, and tagteam never does it by itself. Use a
second account only if it is really yours to use (for example, one for work and one personal). Using extra accounts to
get around a usage limit can break the provider's terms and get accounts suspended.

## 5. Keep it private

- **Switching accounts shares your work with that account.** The next agent gets the handoff and parts of your
  conversation. Do not continue company work on a personal account unless your company allows it.
- **To keep conversations out of handoffs** in a project, run `tt history off` there.
- **Your logins stay with Claude Code and Codex.** tagteam never reads, copies or uploads them.

## If something goes wrong

| You see | Do this |
|---|---|
| `signed out` | `tt auth claude2` (or the name shown) |
| `are the same account` | Sign out in the browser, run `tt auth claude2 --again`, and choose the other account |
| `Not inside a git repository` | Go to your project folder, or run `git init` in it |
| Anything else | `tt doctor` |
