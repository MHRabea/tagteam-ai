// `tt split`: divide one task between Claude Code and Codex, working at the same time.
// 1. A planner agent reads the repo (read-only) and splits the task into pieces that change different files.
// 2. Each piece is delegated (see delegate.js) to the other AI in turn: its own worktree, its own branch, only its
//    own files allowed, your test command run by tagteam.
// 3. `tt split merge` merges the pieces that passed, one by one, and stops at the first conflict.
// Pieces go to different AIs, never to two logins of the same one: that would be using a second account to get more
// usage, which providers' terms may not allow.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as store from './store.js';
import { git, tryGit, gitState } from './git.js';
import { readConfig, isLogin, accountEnv } from './profiles.js';
import { resolveCommand, cleanEnv } from './launcher.js';
import { delegate, preflight, readDelegation, renderDelegation } from './delegate.js';
import { runTests } from './verify.js';

const splitFile = (root, name) => path.join(store.projectDir(root), 'splits', `${store.validateTaskId(name)}.json`);
export const readSplit = (root, name) => store.readJson(splitFile(root, name), null);

export function planPrompt(task) {
  return [
    'You are planning how to split one coding task between two AI agents that work at the same time, each in its own',
    'git worktree. Read the repository, but do not change anything.',
    '',
    'Split the task into 2 or 3 pieces that change DIFFERENT files, so they can be merged without conflicts.',
    'Each brief must be complete on its own: the agent doing it sees only its brief.',
    'paths lists the files or globs (like src/api/**) that piece may change. No file may belong to two pieces.',
    'If the task cannot be split that way, return no pieces.',
    '',
    'Reply with JSON only, no other text:',
    '{"pieces":[{"title":"short title","brief":"full instructions","paths":["src/a.js","test/a.test.js"]}]}',
    '',
    `The task: ${task}`,
  ].join('\n');
}

// The last {"pieces": ...} object in an agent's reply.
export function parsePlan(text) {
  const s = String(text ?? '');
  for (let start = s.lastIndexOf('{"pieces"'); start !== -1; start = s.lastIndexOf('{"pieces"', start - 1)) {
    for (let end = s.indexOf('}', start); end !== -1; end = s.indexOf('}', end + 1)) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {}
    }
    if (start === 0) break;
  }
  const loose = s.match(/\{\s*"pieces"[\s\S]*\}/);
  if (loose) {
    try {
      return JSON.parse(loose[0]);
    } catch {}
  }
  return null;
}

const GLOB = /[*?[{]/;
const prefix = (g) => g.split(GLOB)[0];
// Whether two path patterns could name the same file. Errs on the side of "yes".
export function overlaps(a, b) {
  if (a === b) return true;
  if (GLOB.test(a) && prefix(b).startsWith(prefix(a))) return true;
  if (GLOB.test(b) && prefix(a).startsWith(prefix(b))) return true;
  return false;
}

export function checkPlan(plan) {
  const pieces = plan?.pieces;
  if (!Array.isArray(pieces) || pieces.length < 2) throw new Error('The planner could not split this task into independent pieces. Give it to one agent instead.');
  if (pieces.length > 4) throw new Error(`The plan has ${pieces.length} pieces; split into at most 4.`);
  for (const [i, p] of pieces.entries()) {
    const n = i + 1;
    if (typeof p?.title !== 'string' || !p.title.trim()) throw new Error(`Piece ${n} has no title.`);
    if (typeof p.brief !== 'string' || !p.brief.trim()) throw new Error(`Piece ${n} has no brief.`);
    if (!Array.isArray(p.paths) || !p.paths.length || !p.paths.every((x) => typeof x === 'string' && x.trim())) {
      throw new Error(`Piece ${n} ("${p.title}") lists no paths it may change.`);
    }
    for (const x of p.paths) {
      if (path.isAbsolute(x) || x.split(/[\\/]/).includes('..')) throw new Error(`Piece ${n} path "${x}" must stay inside the repo.`);
    }
  }
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      for (const a of pieces[i].paths) {
        const b = pieces[j].paths.find((x) => overlaps(a, x));
        if (b) throw new Error(`Pieces ${i + 1} and ${j + 1} could both change "${a}" / "${b}": they would conflict when merged.`);
      }
    }
  }
  return pieces.map((p) => ({ title: p.title.trim(), brief: p.brief.trim(), paths: p.paths.map((x) => x.trim()) }));
}

// The two AIs to alternate between: one Claude Code and one Codex profile, signed in with the user's own login.
export function splitAgents(cfg = readConfig()) {
  const pick = (agent) => (cfg.profiles[agent] && isLogin(cfg.profiles[agent]) ? agent
    : Object.keys(cfg.profiles).find((n) => isLogin(cfg.profiles[n]) && cfg.profiles[n].agent === agent));
  const agents = [pick('claude'), pick('codex')].filter(Boolean);
  if (agents.length < 2) throw new Error('tt split needs both Claude Code and Codex signed in. Run: tt auth');
  return agents;
}

export const assign = (pieces, agents) => pieces.map((p, i) => ({ ...p, to: agents[i % agents.length] }));

// Ask one agent, read-only, for the plan.
export function askPlanner(root, task, { planner, timeoutMs = 10 * 60_000 } = {}) {
  const cfg = readConfig();
  const name = planner ?? splitAgents(cfg)[0];
  const p = cfg.profiles[name];
  if (!p || !isLogin(p)) throw new Error(`No signed-in Claude Code or Codex profile named "${name}".`);
  const { cmd, pre, shell } = resolveCommand(p.agent);
  const args = p.agent === 'claude' ? ['-p', '--permission-mode', 'plan'] : ['exec', '--sandbox', 'read-only', '-'];
  const env = { ...cleanEnv(process.env, p), ...accountEnv(p), TAGTEAM_DELEGATED: '1' };
  return new Promise((resolve, reject) => {
    let out = '';
    const child = spawn(cmd, [...pre, ...args], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'], shell: shell ?? false, windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stdin.on('error', () => {});
    child.stdin.end(planPrompt(task));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ planner: name, plan: parsePlan(out) });
    });
  });
}

export function renderPlan(pieces) {
  return pieces.map((p, i) => `${i + 1}. ${p.title} → ${p.to}\n   may change: ${p.paths.join(', ')}\n   ${p.brief.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
}

// Check every piece can start before any of them does (clean tree, free branch names, profiles that run).
export function preflightAll(root, name, pieces, opts = {}) {
  for (const [i, p] of pieces.entries()) preflight(root, { brief: p.brief, taskId: `${name}-${i + 1}`, to: p.to, ...opts });
}

export async function runSplit(root, name, task, pieces, { test, setup, timeoutMin, planner, log = console.log } = {}) {
  name = store.validateTaskId(name);
  if (readSplit(root, name)) throw new Error(`A split named "${name}" already exists. See: tt split status ${name}`);
  preflightAll(root, name, pieces, { test, setup, timeoutMin });
  const record = { name, task, test: test ?? null, planner: planner ?? null, created_at: new Date().toISOString(), base: gitState(root).head,
    pieces: pieces.map((p, i) => ({ ...p, task_id: `${name}-${i + 1}` })) };
  store.writeJson(splitFile(root, name), record);
  log(`▶ tagteam: splitting "${task}" into ${pieces.length} pieces, running at the same time.`);
  const results = await Promise.all(record.pieces.map((p, i) =>
    delegate(root, { brief: p.brief, title: p.title, taskId: p.task_id, to: p.to, allowedPaths: p.paths, test, setup, timeoutMin,
      log: (line) => log(String(line).split('\n').map((l) => `[${i + 1}] ${l}`).join('\n')) })
      .catch((e) => ({ task_id: p.task_id, ok: false, problems: [e.message], files: [] }))));
  return { record, results };
}

export function splitStatus(root, name) {
  const s = readSplit(root, name);
  if (!s) throw new Error(`No split named "${name}" in this repo.`);
  const parts = s.pieces.map((p, i) => {
    const r = readDelegation(root, p.task_id);
    return `## ${i + 1}. ${p.title} (${p.to})\n${r ? renderDelegation(r) : 'Not started.'}`;
  });
  return `# Split "${s.name}": ${s.task}\n\n${parts.join('\n\n')}`;
}

// Merge the pieces that passed into the current branch, one at a time. A conflict stops it with the branch unchanged.
export function mergeSplit(root, name, { log = console.log } = {}) {
  const s = readSplit(root, name);
  if (!s) throw new Error(`No split named "${name}" in this repo.`);
  const now = gitState(root);
  if (now.dirty_files.length) throw new Error(`Commit or stash your changes before merging (${now.dirty_files.slice(0, 5).join(', ')}).`);
  const merged = [];
  const skipped = [];
  for (const [i, p] of s.pieces.entries()) {
    const r = readDelegation(root, p.task_id);
    if (!r || r.state !== 'done') {
      skipped.push(`${i + 1}. ${p.title}: not finished`);
      continue;
    }
    if (!r.ok) {
      skipped.push(`${i + 1}. ${p.title}: ${r.problems.join(', ')}`);
      continue;
    }
    try {
      git(root, 'merge', '--no-ff', '-m', `tagteam split ${s.name}: ${p.title}`, r.branch);
      merged.push(`${i + 1}. ${p.title} (${r.branch})`);
    } catch (e) {
      const conflict = tryGit(root, 'diff', '--name-only', '--diff-filter=U');
      tryGit(root, 'merge', '--abort');
      const why = conflict ? 'conflicts with what was merged before it' : `git refused the merge: ${String(e.stderr || e.message).trim().split('\n').at(-1)}`;
      skipped.push(`${i + 1}. ${p.title}: ${why}; merge ${r.branch} by hand`);
      break;
    }
  }
  log(merged.length ? `Merged:\n${merged.map((m) => `- ${m}`).join('\n')}` : 'Nothing merged.');
  if (skipped.length) log(`Not merged:\n${skipped.map((m) => `- ${m}`).join('\n')}`);
  // Each piece passed on its own; what matters now is the pieces together.
  let tests = null;
  if (merged.length && s.test) {
    log(`\n… tagteam: running your tests on the merged result: ${s.test}`);
    const t = runTests(root, s.test, { stdio: 'pipe' });
    tests = t.couldNotRun ? 'unknown' : t.code === 0 && !t.timedOut ? 'pass' : 'fail';
    log(tests === 'pass' ? '✓ Tests pass on the merged result.' : `✗ Tests ${tests === 'fail' ? 'fail' : 'could not run'} on the merged result. Fix them, or undo the merges with git reset.`);
  } else if (merged.length) log('\nRun your tests on the merged result before you push.');
  return { merged, skipped, tests };
}

export const planFromFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
