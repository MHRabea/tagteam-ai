// `tagteam auth` and `tagteam switch`: sign in to every account once, then move the work between them with one command.
// Signing in is always the agent's own login, done by the user. tagteam only starts it and asks whether it worked.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { buildProfile, isLogin, readConfig, saveProfile } from './profiles.js';
import { nativeLogin, resolveCommand } from './launcher.js';
import { capture } from './handoff.js';
import { transcriptOf } from './history.js';
import { gitState } from './git.js';
import { latestHandoff } from './store.js';
import { findCodexTranscript } from './transcript.js';

const PROVIDERS = { claude: 'Claude Code', codex: 'ChatGPT (Codex)' };

const installed = (agent) => {
  try {
    resolveCommand(agent);
    return true;
  } catch {
    return false;
  }
};

async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} [y/N] `)).trim();
  rl.close();
  return /^y(es)?$/i.test(a);
}

const firstFree = (agent, profiles) => {
  let n = 2;
  while (profiles[`${agent}${n}`]) n++;
  return `${agent}${n}`;
};

// Sign in to the named accounts, creating the profiles that do not exist yet. With no names: every login profile, the
// agents installed here, and (in a terminal) an offer to add a second account. Returns the names still signed out.
export async function auth(names, { configDir, interactive = Boolean(process.stdin.isTTY), login = nativeLogin, onPath = installed, ask = confirm, log = console.log } = {}) {
  if (configDir && names.length !== 1) throw new Error('--config-dir needs exactly one account name, e.g. tagteam auth claude2 --config-dir ~/.claude-work');
  const add = (name) => {
    const second = !PROVIDERS[name];
    saveProfile(name, buildProfile(name, second || configDir ? { account: true, configDir } : {}), null);
    log(`✓ added account ${name}`);
  };

  let targets = [...new Set(names)];
  if (targets.length) {
    for (const n of targets) {
      const p = readConfig().profiles[n];
      if (!p) add(n);
      else if (!isLogin(p)) throw new Error(`"${n}" does not use a Claude Code or ChatGPT login.`);
      else if (configDir && p.configDir !== buildProfile(n, { account: true, configDir }).configDir) throw new Error(`"${n}" already exists. To point it at another folder: tagteam profile rm ${n}`);
    }
  } else {
    for (const agent of Object.keys(PROVIDERS)) {
      if (!readConfig().profiles[agent] && onPath(agent)) add(agent);
      const { profiles } = readConfig();
      const own = Object.values(profiles).filter((p) => isLogin(p) && p.agent === agent);
      if (interactive && own.length === 1 && (await ask(`Add a second ${PROVIDERS[agent]} account?`))) add(firstFree(agent, profiles));
    }
    const { profiles } = readConfig();
    targets = Object.keys(profiles).filter((n) => isLogin(profiles[n]));
    if (!targets.length) throw new Error('Neither Claude Code nor Codex is installed here.');
  }

  const out = [];
  for (const n of targets) {
    const p = readConfig().profiles[n];
    try {
      let ok = (await login(p, { status: true })) === 0;
      if (!ok && interactive) {
        log(`\n→ ${n}: sign in to ${PROVIDERS[p.agent]}${p.configDir ? '. Pick the right account: your browser may still be signed in to the other one' : ''}.`);
        await login(p);
        ok = (await login(p, { status: true })) === 0;
      }
      log(`${ok ? '✓' : '✗'} ${n.padEnd(14)} ${ok ? 'signed in' : `signed out (in a terminal: tagteam auth ${n})`}`);
      if (!ok) out.push(n);
    } catch (e) {
      log(`✗ ${n.padEnd(14)} ${e.message}`);
      out.push(n);
    }
  }
  if (!out.length) log('\nContinue your work on any of them: tagteam switch <name>');
  return out;
}

// The profile to switch to, signed in.
export async function switchTarget(name, { interactive = Boolean(process.stdin.isTTY), login = nativeLogin, log = console.log } = {}) {
  const { profiles } = readConfig();
  const runnable = Object.keys(profiles).filter((n) => profiles[n].agent !== 'none');
  if (!name) throw new Error(`Usage: tagteam switch <name>. You have: ${runnable.join(', ') || 'none yet (tagteam auth)'}`);
  if (!runnable.includes(name)) throw new Error(`No account or profile named "${name}". You have: ${runnable.join(', ') || 'none'}. Add an account with: tagteam auth ${name}`);
  const p = profiles[name];
  if (isLogin(p) && (await login(p, { status: true })) !== 0) {
    if (!interactive) throw new Error(`${name} is signed out. In a terminal, run: tagteam auth ${name}`);
    log(`${name} is signed out, so sign in first.`);
    await login(p);
    if ((await login(p, { status: true })) !== 0) throw new Error(`${name} is still signed out.`);
  }
  return name;
}

const mtime = (file) => fs.statSync(file).mtimeMs;

// Save where the work stands before leaving it. Codex opened outside tagteam does not say where its transcript is, so
// look for one from this repo that is newer than the last save.
export function saveBeforeSwitch(root) {
  const prev = latestHandoff(root);
  let transcript = transcriptOf(prev);
  if (!process.env.TAGTEAM_TASK) {
    const since = prev ? Date.parse(prev.created_at) : Date.now() - 24 * 3_600_000;
    const homes = [undefined, ...Object.values(readConfig().profiles).filter((p) => p.agent === 'codex' && p.configDir).map((p) => p.configDir)];
    for (const home of homes) {
      const found = findCodexTranscript(since, { root: path.resolve(root), ...(home ? { home } : {}) });
      if (found && (!transcript || mtime(found) > mtime(transcript))) transcript = found;
    }
  }
  const unchanged = prev && prev.git?.diff_hash === gitState(root).diff_hash && prev.git?.head === gitState(root).head;
  if (unchanged && transcript === transcriptOf(prev)) return prev;
  return capture(root, { source: 'auto', reason: 'switch', transcript_path: transcript ?? undefined });
}
