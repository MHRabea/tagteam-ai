// Which desktop app this process runs under, if any. Claude Code in the Claude desktop app sets
// CLAUDE_CODE_ENTRYPOINT=claude-desktop; the Codex desktop app runs Codex with a desktop originator. null in a terminal.
export function hostApp(env = process.env) {
  if (env.CLAUDE_CODE_ENTRYPOINT === 'claude-desktop' || env.CLAUDE_CODE_DESKTOP_APP_VERSION) return 'claude';
  if (/desktop/i.test(env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ?? '')) return 'codex';
  return null;
}

// The desktop app to open when a session in `host` stopped on a usage limit: the other AI, only with auto-switch on.
export const limitSwitchTo = (host, { autoSwitch } = {}, limited = false) =>
  host && autoSwitch && limited ? (host === 'claude' ? 'codex' : 'claude') : null;
