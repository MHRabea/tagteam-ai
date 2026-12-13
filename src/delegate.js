// `tagteam delegate`: hand one bounded task to another agent (Codex or Claude Code, on the user's own login or key) while
// the current agent keeps working. The delegate runs headless in its own git worktree on its own branch, so it never
// touches the caller's checkout. When it exits, tagteam measures what it did instead of trusting what it says:
// the files it changed, the rules those files break, files outside the allowed scope, and the result of the test
// command the user configured (never one the delegate wrote). Nothing is merged: the branch is left for review.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as store from './store.js';
import { git, tryGit, gitRoot, gitState, filesChangedInRange, untrackedFiles } from './git.js';
import { capture, checkGuardrails, matchesPath } from './handoff.js';
import { readConfig, decryptKey, needsKey } from './profiles.js';
import { buildLaunch, resolveCommand, CLAUDE_START } from './launcher.js';
import { runTests, compare } from './verify.js';
import { redact } from './redact.js';

export const DEFAULTS = { to: 'codex', timeoutMin: 30, sandbox: 'workspace-write' };

export const branchFor = (taskId) => `tagteam/delegate/${taskId}`;
const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// Worktrees live in ~/.tagteam, except on Windows for a repo outside the user's profile: those go next to the repo.
// Codex's Windows sandbox needs a permission on C:\Users\<name> that Codex often fails to grant (its sandbox log says
// "failed to grant non-inheriting read-attributes ACE on user profile"). Node then dies with "EPERM: lstat
// 'C:\Users\<name>'" on any script below it, so the delegate cannot run its tests.
export function worktreeFor(root, taskId, { platform = process.platform, userHome = os.homedir() } = {}) {
  const usual = path.join(store.home(), 'worktrees');
  const parent = path.dirname(root);
  const beside = platform === 'win32' && inside(userHome, usual) && !inside(userHome, root) && !gitRoot(parent);
  return path.join(beside ? path.join(parent, '.tagteam-worktrees') : usual, store.projectId(root), taskId);
}
const recordFile = (root, taskId) => path.join(store.projectDir(root), 'delegations', `${taskId}.json`);
export const readDelegation = (root, taskId) => store.readJson(recordFile(root, taskId), null);

// Delegation settings: built-in defaults, then "delegate" in ~/.tagteam/profiles.json, then command-line options.
export function delegateSettings(cfg, opts = {}) {
  const s = { ...DEFAULTS, ...(cfg.delegate ?? {}) };
  for (const k of ['to', 'test', 'setup', 'timeoutMin', 'sandbox']) if (opts[k] !== undefined) s[k] = opts[k];
  return s;
}

// What the delegate is asked to do: the brief, its scope and how to finish.
export function instruction(brief, allowedPaths = []) {
  const scope = allowedPaths.length
    ? ` Only change files matching: ${allowedPaths.join(', ')}. Files outside them will be flagged and the result rejected.`
    : '';
  return `${brief.trim()}${scope} Work only in this checkout. Save a handoff with what you did, the tests you ran and their real result before you stop.`;
}

// The brief the delegate starts from, saved as the first handoff of its own worktree.
export function briefFields(brief, allowedPaths = [], title) {
  const text = brief.trim();
  return {
    task: { title: (title?.trim() || text.split('\n')[0]).slice(0, 120), goal: text, acceptance: [] },
    completed: [],
    in_progress: [],
    next_action: instruction(text, allowedPaths),
    known_issues: [],
    pending_checks: [],
    decisions: [],
    constraints: [],
  };
}

// Codex runs headless with `codex exec`. The launcher already builds the provider and MCP flags for `codex`;
// exec mode only needs a sandbox that lets it write inside the worktree. The prompt (buildLaunch's last argument)
// goes in on stdin, followed by the whole task: the context pack is cut to fit a size limit, which would drop the
// end of a long brief, and Windows limits a command line to 32,767 characters.
//
// Claude Code runs with `claude -p`. It has no sandbox here, so it gets file edits in the worktree, tagteam's own
// tools and the user's configured test command (which tagteam runs afterwards anyway); anything else that would
// ask for permission is denied. Its SessionStart hook loads the context pack.
// tagteam's own tools under both names: as a standalone MCP server, and as the Claude Code plugin's server.
const TAGTEAM_TOOLS = ['get_context', 'save_handoff'].flatMap((t) => [`mcp__tagteam__${t}`, `mcp__plugin_tagteam_tagteam__${t}`]);

export function headlessSpec(spec, settings, task, agent = 'codex') {
  if (agent === 'claude') {
    const test = /^[^()\r\n]+$/.test(settings.test ?? '') ? [`Bash(${settings.test})`, `PowerShell(${settings.test})`] : [];
    return {
      ...spec,
      args: ['-p', '--permission-mode', 'acceptEdits', '--allowedTools', ...TAGTEAM_TOOLS, ...test, ...spec.args.filter((a) => a !== CLAUDE_START)],
      input: `# Your task, in full\n\n${task}\n`,
    };
  }
  return {
    ...spec,
    args: ['exec', '--sandbox', settings.sandbox, ...spec.args.slice(0, -1), '-'],
    input: `${spec.args.at(-1)}\n\n# Your task, in full\n\n${task}\n`,
  };
}

// The last error Codex printed, so a failed login or a bad model name shows up in the report and not only in the log.
// Claude Code prints only its final message, so its last line is the error.
export function lastError(logFile, agent = 'codex') {
  try {
    return fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter((l) => (agent === 'claude' ? l.trim() : /^error\b/i.test(l))).at(-1)?.slice(0, 300) ?? null;
  } catch {
    return null;
  }
}

// A worktree has no installed dependencies, and the sandbox usually has no network to install them with.
const depsMissing = (wt) => fs.existsSync(path.join(wt, 'package-lock.json')) && !fs.existsSync(path.join(wt, 'node_modules'));

function runHeadless(spec, cwd, { timeoutMs, logFile }) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const out = fs.openSync(logFile, 'w');
    const child = spawn(spec.cmd, [...spec.pre, ...spec.args], { cwd, env: spec.env, stdio: ['pipe', out, out], shell: spec.shell ?? false });
    child.stdin.on('error', () => {}); // Codex may exit before reading all of it; its exit code tells
    child.stdin.end(spec.input);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      fs.closeSync(out);
      reject(e);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      fs.closeSync(out);
      resolve({ code: code ?? 1, timedOut });
    });
  });
}

// Commit whatever the delegate left uncommitted, so the branch holds all of its work. Returns false when git
// refuses (a commit hook, signing, no identity); the work then stays uncommitted in the worktree.
function commitLeftovers(wt, title) {
  if (!gitState(wt).dirty_files.length) return true;
  if (tryGit(wt, 'add', '-A') === null) return false;
  // Machines without a git identity (CI runners, fresh containers) would refuse the commit: sign it as tagteam.
  const identity = tryGit(wt, 'config', 'user.email') ? [] : ['-c', 'user.name=tagteam delegate', '-c', 'user.email=tagteam@localhost'];
  return tryGit(wt, ...identity, 'commit', '-q', '-m', `tagteam delegate: ${title}`) !== null;
}

// Every file the delegate changed relative to where it started: commits on its branch plus anything uncommitted.
export function changedFiles(wt, base) {
  const committed = filesChangedInRange(wt, base) ?? [];
  const uncommitted = gitState(wt).dirty_files;
  const untracked = untrackedFiles(git(wt, 'status', '--porcelain=v1', '-z', '--untracked-files=all'));
  return [...new Set([...committed, ...uncommitted, ...untracked])].sort();
}

export function outOfScope(files, allowedPaths = []) {
  if (!allowedPaths.length) return [];
  return files.filter((f) => !allowedPaths.some((p) => matchesPath(p, f)));
}

// Everything that can be checked before a branch or worktree exists. Throws with a message for the user.
export function preflight(root, { brief, taskId, to, test, setup, timeoutMin } = {}) {
  if (process.env.TAGTEAM_DELEGATED) throw new Error('This session is itself a delegate, so it cannot delegate again. Do the task here.');
  if (!brief?.trim()) throw new Error('Give the delegate a brief: tagteam delegate --task <id> "what to do"');
  if (!taskId) throw new Error('Name the delegated task with --task <id>; it becomes the branch tagteam/delegate/<id>.');
  taskId = store.validateTaskId(taskId);

  const cfg = readConfig();
  const settings = delegateSettings(cfg, { to, test, setup, timeoutMin });
  const p = cfg.profiles[settings.to];
  if (!p) throw new Error(`No profile named "${settings.to}". Add one with: tagteam profile add codex (ChatGPT login), tagteam profile add claude (Claude login) or tagteam profile add openai --key`);
  if (!['codex', 'claude'].includes(p.agent)) throw new Error(`Delegation runs Codex or Claude Code; "${settings.to}" runs ${p.agent}. Use a codex, openai or claude profile.`);
  const key = needsKey(p) ? decryptKey(p.key) : null;
  if (needsKey(p) && !key) throw new Error(`Profile "${settings.to}" has no API key. Run: tagteam profile add ${settings.to} --key`);
  resolveCommand(p.agent); // fail before any branch or worktree exists
  const timeoutMs = Number(settings.timeoutMin) * 60_000;
  if (!(timeoutMs > 0)) throw new Error('The delegate timeout must be a positive number of minutes.');

  const now = gitState(root);
  if (!now.head) throw new Error('This repo has no commits yet; the delegate needs one to branch from.');
  if (now.dirty_files.length) {
    throw new Error(`Commit or stash your changes first: the delegate starts from the last commit and would not see them (${now.dirty_files.slice(0, 5).join(', ')}${now.dirty_files.length > 5 ? ', ...' : ''}).`);
  }
  const branch = branchFor(taskId);
  if (tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) !== null) {
    throw new Error(`Branch ${branch} already exists. Review or delete it, or pick another --task.`);
  }
  const wt = worktreeFor(root, taskId);
  if (fs.existsSync(wt)) throw new Error(`${wt} already exists. Remove it with: git worktree remove "${wt}"`);
  return { taskId, settings, p, key, timeoutMs, base: now.head, branch, wt };
}

export async function delegate(root, { brief, title, taskId, to, allowedPaths = [], test, setup, timeoutMin, log = console.log } = {}) {
  const { settings, p, key, timeoutMs, base, branch, wt: wtPath, ...pf } = preflight(root, { brief, taskId, to, test, setup, timeoutMin });
  taskId = pf.taskId;

  // The caller's rules, read before the delegate runs, so it cannot loosen them by editing them.
  const rules = store.allConstraints(root);
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });
  git(root, 'worktree', 'add', '-q', '-b', branch, wtPath, base);
  // Use the path git reports. An agent in the worktree finds its repo with git too, and tagteam keys a project by
  // its path, so a spelling through a symlink (macOS /var -> /private/var) would file its handoff elsewhere.
  const wt = gitRoot(wtPath) ?? wtPath;

  // The worktree is its own tagteam project: give it the caller's local rules and decisions, then the brief.
  store.ensureProject(wt);
  for (const c of store.readConstraints(root)) store.addConstraint(wt, c);
  for (const d of store.readDecisions(root)) store.addDecision(wt, d);
  const fields = briefFields(brief, allowedPaths, title);
  const started = Date.now();
  const logFile = path.join(store.projectDir(root), 'delegations', `${taskId}.log`);
  // Before the delegate has run: take the worktree and branch away again.
  const undo = () => {
    tryGit(root, 'worktree', 'remove', '--force', wt);
    tryGit(root, 'branch', '-D', branch);
    fs.rmSync(recordFile(root, taskId), { force: true });
  };
  // buildLaunch reads the task from the environment. Set it only while the launch is built (synchronously),
  // so nothing else in this process sees the delegate's task while it runs. TAGTEAM_DELEGATED stops the delegate from
  // delegating in turn (Codex to Claude to Codex ...).
  const prevTask = process.env.TAGTEAM_TASK;
  let spec;
  try {
    process.env.TAGTEAM_TASK = taskId;
    process.env.TAGTEAM_DELEGATED = '1';
    capture(wt, { source: 'agent', reason: 'delegate', agent: 'tagteam delegate', taskId, fields });
    spec = headlessSpec(buildLaunch(p, wt, key, settings.to), settings, instruction(brief, allowedPaths), p.agent);
  } catch (e) {
    undo();
    throw e;
  } finally {
    delete process.env.TAGTEAM_DELEGATED; // preflight refuses when it was already set
    if (prevTask === undefined) delete process.env.TAGTEAM_TASK;
    else process.env.TAGTEAM_TASK = prevTask;
  }
  store.writeJson(recordFile(root, taskId), { task_id: taskId, to: settings.to, state: 'running', pid: process.pid, started_at: new Date(started).toISOString(), branch, worktree: wt, log: logFile });
  log(`▶ tagteam: delegating "${fields.task.title}" to ${settings.to} on branch ${branch}`);
  log(`  worktree: ${wt}\n  log: ${logFile}`);
  if (settings.setup) {
    log(`… tagteam: preparing the worktree: ${settings.setup}`);
    const s = runTests(wt, settings.setup);
    const dirty = s.code === 0 ? gitState(wt).dirty_files : [];
    if (s.code !== 0 || s.timedOut || dirty.length) {
      undo();
      if (dirty.length) throw new Error(`The setup command changed files in the repo (${dirty.slice(0, 5).join(', ')}), which would be mixed up with the delegate's work. Ignore them in .gitignore or use another command (for npm: npm ci).`);
      throw new Error(`The setup command failed, so nothing was delegated: ${settings.setup} (${s.timedOut ? 'timed out' : s.error ?? `exit ${s.code}`})`);
    }
  }
  const run = await runHeadless(spec, wt, { timeoutMs, logFile });

  const committed = commitLeftovers(wt, fields.task.title);
  const files = changedFiles(wt, base);
  const violations = checkGuardrails(rules, files);
  const scope = outOfScope(files, allowedPaths);
  const ownRules = files.filter((f) => matchesPath('.tagteam', f));
  // Only a handoff the delegate saved itself: hook checkpoints from its session only repeat the brief.
  const handoff = ownHandoff(wt, taskId, started);

  let tests = null;
  if (settings.test) {
    log(`… tagteam: running your test command in the worktree: ${settings.test}`);
    const t = runTests(wt, settings.test, { stdio: 'pipe' });
    const actual = t.couldNotRun ? 'unknown' : t.code === 0 && !t.timedOut ? 'pass' : 'fail';
    const claimed = handoff?.tests?.result ?? 'not_run';
    tests = { command: settings.test, actual, claimed, ...compare(claimed, actual), ...(t.timedOut ? { note: 'timed out' } : {}) };
  }

  const problems = [];
  if (run.timedOut) problems.push(`stopped after ${settings.timeoutMin} min`);
  else if (run.code !== 0) problems.push(`exited with code ${run.code}`);
  if (!files.length) problems.push('changed no files');
  if (violations.length) problems.push('touched protected paths');
  if (scope.length) problems.push('changed files outside the allowed paths');
  if (ownRules.length) problems.push("changed tagteam's rules in the repo");
  if (tests?.actual === 'fail') problems.push('tests fail');
  if (!committed) problems.push('work left uncommitted in the worktree');

  const result = redact(JSON.stringify({
    task_id: taskId,
    state: 'done',
    to: settings.to,
    agent: p.agent,
    at: new Date().toISOString(),
    branch,
    worktree: wt,
    base,
    head: tryGit(wt, 'rev-parse', 'HEAD'),
    exit_code: run.code,
    timed_out: run.timedOut,
    files,
    violations,
    out_of_scope: scope,
    tests,
    handoff: handoff ? { id: handoff.id, next_action: handoff.next_action, completed: handoff.completed, known_issues: handoff.known_issues } : null,
    error: run.code !== 0 && !run.timedOut ? lastError(logFile, p.agent) : null,
    hint: tests?.actual === 'fail' && !settings.setup && depsMissing(wt)
      ? 'Dependencies are not installed in the worktree, so this may not be the delegate\'s fault. Pass --setup "npm ci", or set "delegate": { "setup": "npm ci" } in profiles.json.'
      : null,
    ok: problems.length === 0,
    problems,
    log: logFile,
  }));
  const record = JSON.parse(result);
  store.writeJson(recordFile(root, taskId), record);
  return record;
}

function ownHandoff(wt, taskId, started) {
  for (const id of store.listHandoffs(wt)) {
    const h = store.readHandoff(wt, id);
    if (!h || Date.parse(h.created_at) < started) continue;
    if (h.source === 'agent' && h.reason !== 'delegate' && (h.task_id ?? undefined) === taskId) return h;
  }
  return null;
}

// A record that still says running after its process has gone was cut short (killed, machine restarted).
export function delegationState(r) {
  if (!r || r.state !== 'running') return r?.state ?? null;
  try {
    process.kill(r.pid, 0);
    return 'running';
  } catch (e) {
    return e.code === 'EPERM' ? 'running' : 'interrupted';
  }
}

export function renderDelegation(r) {
  const state = delegationState(r);
  if (state === 'running') return `… tagteam delegate: ${r.to} is still working on "${r.task_id}" (branch ${r.branch}, since ${r.started_at}). Log: ${r.log}`;
  if (state === 'interrupted') return `✗ tagteam delegate: "${r.task_id}" stopped before it finished. Branch ${r.branch} and worktree ${r.worktree} are kept. Log: ${r.log}`;
  const out = [];
  out.push(r.ok
    ? `✓ tagteam delegate: ${r.to} finished "${r.task_id}" on branch ${r.branch}. Review it before merging.`
    : `✗ tagteam delegate: ${r.to} on "${r.task_id}": ${r.problems.join('; ')}. Branch ${r.branch} is kept for a look.`);
  if (r.error) out.push(`✗ Its last error: ${r.error}${/\b401\b|not logged in|\/login/i.test(r.error) ? ` (check the login: ${r.agent === 'claude' ? 'run claude once' : 'codex login status'})` : ''}`);
  out.push(`Files changed (${r.files.length}): ${r.files.join(', ') || 'none'}`);
  for (const v of r.violations) out.push(`✗ Rule "${v.constraint}" — touched: ${v.files.join(', ')}`);
  if (r.out_of_scope.length) out.push(`✗ Outside the allowed paths: ${r.out_of_scope.join(', ')}`);
  if (r.tests) out.push(`${r.tests.ok === false || r.tests.actual === 'fail' ? '✗' : r.tests.ok === null ? '?' : '✓'} Tests (${r.tests.command}): ${r.tests.verdict}${r.tests.note ? ` (${r.tests.note})` : ''}`);
  else out.push('? No test command configured: set "delegate": { "test": "npm test" } in profiles.json or pass --test.');
  if (r.hint) out.push(r.hint);
  if (r.handoff) {
    if (r.handoff.completed?.length) out.push(`Delegate says it did: ${r.handoff.completed.join('; ')}`);
    if (r.handoff.known_issues?.length) out.push(`Delegate's open issues: ${r.handoff.known_issues.join('; ')}`);
    out.push(`Delegate's next step: ${r.handoff.next_action}`);
  } else out.push('The delegate saved no handoff of its own.');
  out.push(`Review: git diff ${r.base.slice(0, 7)}...${r.branch}`);
  out.push(`Merge: git merge ${r.branch}   Clean up: git worktree remove "${r.worktree}" && git branch -D ${r.branch}`);
  out.push(`Log: ${r.log}`);
  return out.join('\n');
}
