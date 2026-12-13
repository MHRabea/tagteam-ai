// `tagteam auth` and `tagteam switch`: sign in to every account once, then move the work between them with one command.
// Signing in is always the agent's own login, done by the user. tagteam only starts it and asks whether it worked.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { buildProfile, isLogin, readConfig, saveProfile, writeConfig } from './profiles.js';
import { cleanEnv, nativeLogin, resolveCommand } from './launcher.js';
import { capture } from './handoff.js';
import { transcriptOf } from './history.js';
import { gitRoot, gitState } from './git.js';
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

export async function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} [y/N] `)).trim();
  rl.close();
  return /^y(es)?$/i.test(a);
}

// What people call an account, as a profile name: chatgpt and openai are Codex.
export function accountName(name, profiles = readConfig().profiles) {
  return Object.hasOwn(profiles, name) ? name : name.replace(/^(chatgpt|openai)/i, 'codex');
}

// Ask the agent's own status command about an account: { signedIn, plan, who }. `who` only tells two accounts apart in
// memory; it is never printed or saved. Codex says whether it is signed in, but not as whom.
export async function accountInfo(p) {
  if (p.agent !== 'claude') return { signedIn: (await nativeLogin(p, { status: true })) === 0 };
  const { cmd, pre } = resolveCommand('claude');
  const out = await new Promise((resolve, reject) => {
    let s = '';
    const child = spawn(cmd, [...pre, 'auth', 'status'], { env: cleanEnv(process.env, p), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    child.stdout.on('data', (d) => (s += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, s }));
  });
  try {
    const j = JSON.parse(out.s);
    return { signedIn: out.code === 0 && j.loggedIn !== false, plan: typeof j.subscriptionType === 'string' ? j.subscriptionType : undefined, who: j.email ? `${j.email} ${j.orgId ?? ''}` : undefined };
  } catch {
    return { signedIn: out.code === 0 };
  }
}

// "Here is where you are": every account, whether it is signed in, and how to start. Returns the names signed out.
export async function showAccounts(names, { info = accountInfo, log = console.log } = {}) {
  const { profiles } = readConfig();
  const list = names ?? Object.keys(profiles).filter((n) => isLogin(profiles[n]));
  if (!list.length) {
    log('No accounts yet. Run: tt auth');
    return [];
  }
  const rows = await Promise.all(list.map(async (n) => ({ n, p: profiles[n], ...(await info(profiles[n]).catch(() => ({ signedIn: false, missing: true }))) })));
  try {
    (await import('./readiness.js')).writeAccountStatus(rows); // for the setup check at session start
  } catch {}
  log(`\n${'ACCOUNT'.padEnd(14)} ${'SERVICE'.padEnd(17)} ${'PLAN'.padEnd(8)} STATUS`);
  for (const r of rows) {
    const status = r.signedIn ? 'signed in' : r.missing ? `${r.p.agent} is not installed` : `signed out, run: tt auth ${r.n}`;
    log(`${r.n.padEnd(14)} ${PROVIDERS[r.p.agent].padEnd(17)} ${(r.plan ?? '-').padEnd(8)} ${status}`);
  }
  for (const [i, r] of rows.entries()) {
    const twin = rows.slice(0, i).find((x) => r.who && x.who === r.who);
    if (twin) log(`\n! ${twin.n} and ${r.n} are the same account. Sign out in the browser, run "tt auth ${r.n} --again" and choose your other account.`);
  }
  const ready = rows.filter((r) => r.signedIn).map((r) => r.n);
  if (ready.length) log(`\nStart work:       tt run ${ready[0]}${ready[1] ? `\nContinue it on:   tt switch ${ready[1]}` : ''}\nStep by step:     tt guide`);
  return rows.filter((r) => !r.signedIn).map((r) => r.n);
}

// A config folder holds a login, so it must not sit where a commit could pick it up, or be another account's folder.
function checkFolder(name, dir) {
  let parent = dir;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  if (gitRoot(parent)) throw new Error(`${dir} is inside a git repository, so the login could be committed. Choose a folder outside it.`);
  const { profiles } = readConfig();
  const other = Object.keys(profiles).find((n) => n !== name && profiles[n].configDir && path.resolve(profiles[n].configDir) === dir);
  if (other) throw new Error(`"${other}" already uses ${dir}. Each account needs its own folder.`);
}

const firstFree = (agent, profiles) => {
  let n = 2;
  while (profiles[`${agent}${n}`]) n++;
  return `${agent}${n}`;
};

// Sign in to the named accounts, creating the profiles that do not exist yet. With no names: every login profile, the
// agents installed here, and (in a terminal) an offer to add a second account. Returns the names still signed out.
export async function auth(names, { configDir, again = false, interactive = Boolean(process.stdin.isTTY), login = nativeLogin, onPath = installed, ask = confirm, info = accountInfo, log = console.log } = {}) {
  if (configDir && names.length !== 1) throw new Error('--config-dir needs exactly one account name, e.g. tt auth claude2 --config-dir ~/.claude-work');
  const add = (name) => {
    const p = buildProfile(name, !PROVIDERS[name] || configDir ? { account: true, configDir } : {});
    if (configDir) checkFolder(name, p.configDir);
    saveProfile(name, p, null);
    log(`✓ added account ${name}`);
  };

  // "tt auth plans" only looks.
  if (['plans', 'status', 'list'].includes(names[0])) return showAccounts(null, { info, log });
  // "tt auth check": refresh the cached sign-in status quietly (started in the background at session start).
  if (names[0] === 'check') return showAccounts(null, { info, log: () => {} });

  let targets = [...new Set(names.map((n) => accountName(n)))];
  // "tt auth claude" means all of your Claude Code accounts, "tt auth chatgpt" all of your ChatGPT ones.
  const only = !configDir && targets.length === 1 && PROVIDERS[targets[0]] ? targets[0] : null;
  if (targets.length && !only) {
    for (const n of targets) {
      const p = readConfig().profiles[n];
      if (!p) add(n);
      else if (!isLogin(p)) throw new Error(`"${n}" does not use a Claude Code or ChatGPT login.`);
      else if (configDir && p.configDir !== buildProfile(n, { account: true, configDir }).configDir) throw new Error(`"${n}" already exists. To point it at another folder: tt profile rm ${n}`);
    }
  } else {
    for (const agent of only ? [only] : Object.keys(PROVIDERS)) {
      if (!onPath(agent)) {
        if (only) throw new Error(`${PROVIDERS[agent]} is not installed here.`);
        continue;
      }
      if (!readConfig().profiles[agent]) add(agent);
      const { profiles } = readConfig();
      const own = Object.values(profiles).filter((p) => isLogin(p) && p.agent === agent);
      if (interactive && own.length === 1 && (await ask(`Add a second ${PROVIDERS[agent]} account?`))) add(firstFree(agent, profiles));
    }
    const { profiles } = readConfig();
    targets = Object.keys(profiles).filter((n) => isLogin(profiles[n]) && (!only || profiles[n].agent === only));
    if (!targets.length) throw new Error('Neither Claude Code nor Codex is installed here.');
  }

  for (const n of targets) {
    const p = readConfig().profiles[n];
    try {
      const redo = again && !only && names.length;
      if (interactive && (redo || (await login(p, { status: true })) !== 0)) {
        log(`\n→ ${n}: sign in to ${PROVIDERS[p.agent]}${p.configDir ? '. Pick the right account: your browser may still be signed in to the other one' : ''}.`);
        await login(p);
      }
    } catch (e) {
      log(`✗ ${n}: ${e.message}`);
    }
  }
  return showAccounts(targets, { info, log });
}

// The profile to switch to, signed in.
export async function switchTarget(name, { interactive = Boolean(process.stdin.isTTY), login = nativeLogin, log = console.log } = {}) {
  const { profiles } = readConfig();
  const runnable = Object.keys(profiles).filter((n) => profiles[n].agent !== 'none');
  if (!name) throw new Error(`Usage: tt switch <name>. You have: ${runnable.join(', ') || 'none yet (tt auth)'}`);
  name = accountName(name, profiles);
  if (!runnable.includes(name)) throw new Error(`No account or profile named "${name}". You have: ${runnable.join(', ') || 'none'}. Add an account with: tt auth ${name}`);
  const p = profiles[name];
  if (isLogin(p) && (await login(p, { status: true })) !== 0) {
    if (!interactive) throw new Error(`${name} is signed out. In a terminal, run: tt auth ${name}`);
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

// Asked once, in tagteam setup: when one AI stops on a usage limit, start the other one by itself? Saved as
// autoSwitch in profiles.json. It only ever crosses to the other AI: never to a second login of the same one.
export async function askAutoSwitch({ interactive = Boolean(process.stdin.isTTY), ask = confirm, log = console.log } = {}) {
  const cfg = readConfig();
  if (!interactive || cfg.autoSwitch !== undefined) return cfg.autoSwitch;
  const logins = Object.values(cfg.profiles).filter(isLogin);
  if (!['claude', 'codex'].every((agent) => logins.some((p) => p.agent === agent))) return undefined;
  const yes = await ask('When Claude Code or Codex stops on a usage limit, start the other one on the same task by itself?');
  writeConfig({ ...readConfig(), autoSwitch: yes });
  log(yes ? '✓ Auto-switch on. Turn it off with: tt auto-switch off' : 'Auto-switch off. tagteam will ask each time. Turn it on with: tt auto-switch on');
  return yes;
}
