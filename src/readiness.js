// A short setup check at session start: things that would make a handoff fail later, said up front.
// It must stay fast (it runs in the SessionStart hook), so account sign-in comes from a cache that `tt auth`,
// `tt auth plans` and a background `tt auth check` keep fresh; nothing here starts an agent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from './store.js';

const STALE_MS = 12 * 60 * 60 * 1000;
const cacheFile = () => path.join(store.home(), 'accounts-status.json');

export function writeAccountStatus(rows) {
  const prev = store.readJson(cacheFile(), { accounts: {} });
  const accounts = { ...prev.accounts };
  for (const r of rows) accounts[r.n] = { signedIn: Boolean(r.signedIn), missing: Boolean(r.missing) };
  store.writeJson(cacheFile(), { checked_at: new Date().toISOString(), accounts });
}

export function accountStatus(now = Date.now()) {
  const c = store.readJson(cacheFile(), null);
  if (!c?.checked_at) return { stale: true, signedOut: [] };
  const signedOut = Object.entries(c.accounts ?? {}).filter(([, a]) => !a.signedIn && !a.missing).map(([n]) => n);
  return { stale: now - Date.parse(c.checked_at) > STALE_MS, signedOut };
}

const tomlPath = (p) => path.resolve(p).toLowerCase();

// Codex runs a repo's .codex/hooks.json only after the user trusts it (/hooks in the CLI, Settings → Hooks in the app).
// It records that in config.toml as [hooks.state.'<file>:<event>:<i>:<j>'] with a trusted_hash.
export function codexHooksUntrusted(root, { codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex') } = {}) {
  const hooks = path.join(root, '.codex', 'hooks.json');
  if (!fs.existsSync(hooks)) return false;
  let config = '';
  try {
    config = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
  } catch {
    return true;
  }
  const want = tomlPath(hooks);
  for (const m of config.matchAll(/\[hooks\.state\.'([^']+):session_start:\d+:\d+'\]\s*\n\s*trusted_hash\s*=/g)) {
    if (tomlPath(m[1]) === want) return false;
  }
  return true;
}

// Lines for the session context, or '' when everything looks ready.
export function setupNotes(root, { status = accountStatus(), untrusted = codexHooksUntrusted(root) } = {}) {
  const lines = [];
  if (status.signedOut.length) {
    lines.push(`- Signed out: ${status.signedOut.join(', ')}. A handoff to ${status.signedOut.length > 1 ? 'them' : 'it'} will stop at the sign-in. Tell the user to run: tt auth ${status.signedOut[0]}`);
  }
  if (untrusted) {
    lines.push('- Codex has not trusted this repo\'s tagteam hooks yet, so Codex sessions here save no checkpoints. Tell the user: in Codex, open /hooks (CLI) or Settings → Hooks (desktop app) and trust them.');
  }
  return lines.length ? `## Setup check\n${lines.join('\n')}\n` : '';
}
