# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this repository
(Security → Report a vulnerability). You will get a reply within 7 days.

## What tagteam handles

| Data | Where it lives | Protection |
|---|---|---|
| API keys | OS key store: Windows DPAPI, macOS Keychain, Linux Secret Service | `profiles.json` holds only ciphertext or a reference. Keys reach agents through environment variables, and reach OS tools through stdin, never through command-line arguments |
| Handoffs, memory, decisions | `~/.tagteam/projects/<id>/` | Pattern-based redaction runs before storage. Explicit team sharing can write handoffs and constraints to the checkout |
| Local transcript excerpts | Local checkpoints under `~/.tagteam/projects/<id>/` | Recent messages and assistant excerpts are redacted and excluded from shared handoffs |
| Conversation handed over | The next agent, and so its provider or account | Redacted excerpts of the last session, and the rest on request (`get_history`). Off per project: `tt history off` |
| Safety copy of uncommitted files | A commit in the local git repository that no branch points at | Never pushed by git on its own. Ignored files and common secret files are left out. Git deletes it after about two weeks |
| Summarizer input | The summarizer profile you configured, when tagteam needs it to write a handoff | The redacted transcript and diff may be sent to that provider. Use `--no-summary` to disable this |

tagteam never reads, copies or stores subscription logins (Claude, ChatGPT). Each account signs in with
the agent's own login command. A second account gets its own config folder, which the agent fills and tagteam
does not open; `--config-dir` refuses a folder inside a git repository. `tt auth plans` runs the agent's own status
command and shows the plan only. Moving between two accounts of one provider always needs the user.

## Known limits

- Redaction is pattern based. It catches common key formats, tokens, passwords in URLs,
  `KEY=value` secrets and private keys, but it cannot recognise every secret. Review what
  you put in constraints and memory.
- Redaction is for secrets. Names, email addresses and business data in a conversation are not removed.
- Codex receives its starting context as a command-line argument, which other users of the same computer may be able
  to see while it runs.
- Handoff text is written by AI agents and loaded into the next agent as context. Treat it like
  any other repo content an agent reads; tagteam does not make it trusted.
- File guards are checks around supported agent operations. Keep the receiving client's
  filesystem sandbox and approval settings in place.
- `TAGTEAM_KEY_STORE=plain` stores keys unencrypted. Use it only in throwaway CI or containers.
