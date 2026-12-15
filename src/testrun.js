// When the tests last ran, and on which files. An agent often runs the tests, edits more code, then saves a handoff
// that still reports the old result: "fail" can then fail for a different reason, and "pass" may no longer hold.
// The guard hook sees every shell command before it runs, so a test command records the git state it is about to
// test; a handoff saved later carries that state (tests.ran_on) and is flagged when the code changed after the run.
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as store from './store.js';
import { gitState, tryGit } from './git.js';

const file = (root) => path.join(store.projectDir(root), 'test-run.json');

// Keep the latest run at the top level for 0.9.7 readers. Index older snapshots
// by digest so we don't retain a history of raw shell arguments.
const commandKey = (command) => createHash('sha256').update(command.trim()).digest('hex');
const MAX_PREVIOUS = 31;
const snapshot = ({ at, head, diff_hash, dirty_files }) => ({ at, head, diff_hash, dirty_files });

export function readTestRun(root) {
  const run = store.viewJson(file(root), null);
  return run && { command: run.command, ...snapshot(run) };
}

// Common test runners, matched where a command starts (so `cat jest.config.js` is not a test run). A command that
// contains the handoff's own test command counts too.
const RUNNER = /^(?:(?:npm|pnpm|yarn|bun)(?:\.cmd)?\s+(?:run\s+)?test\b|node\s+--test\b|(?:vitest|jest|mocha|pytest|phpunit|rspec|playwright\s+test)(?:\s|$)|python3?\s+-m\s+(?:pytest|unittest)\b|go\s+test\b|cargo\s+test\b|dotnet\s+test\b|(?:\.\/)?(?:mvnw?|gradlew?)\s+(?:\S+\s+)*test\b|deno\s+test\b)/i;
// Wrappers and env assignments in front of the runner: `CI=1 npx vitest run`, `uv run pytest`.
const PREFIX = /^(?:\w+=\S*\s+|npx\s+|bunx\s+|pnpm\s+(?:exec|dlx)\s+|yarn\s+(?:exec\s+)?(?=vitest|jest|mocha|playwright)|uv\s+run\s+|poetry\s+run\s+|\$env:\w+\s*=\s*\S+\s*;\s*)+/i;
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// tagteam's own commands carry handoff text that can name a test command ("tests": {"command": "npm test"}).
const TAGTEAM = /^(?:tagteam|tt)(?:\.cmd)?(?:\s|$)/i;

export function isTestCommand(command, known) {
  const c = norm(command);
  if (!c) return false;
  const parts = c.split(/&&|\|\||[;|]/).map((part) => part.trim().replace(PREFIX, ''));
  if (parts.some((part) => TAGTEAM.test(part))) return false;
  const k = norm(known);
  return parts.some((part) => (k && (part === k || part.startsWith(`${k} `))) || RUNNER.test(part));
}

// Called just before the command runs, so the state recorded is the state the tests see.
export function recordTestRun(root, command, git = gitState(root)) {
  if (!store.isRegistered(root)) return null;
  // Unlike detection, matching must preserve quoted whitespace, filters and shell operators.
  const run = { command: command.trim(), ...snapshot(git), at: new Date().toISOString() };
  return store.withLock(root, () => {
    const last = store.readJson(file(root), null);
    const previous = new Map(Object.entries(last?.previous ?? {}));
    if (last?.command) previous.set(commandKey(last.command), snapshot(last));
    previous.delete(commandKey(run.command));
    store.writeJson(file(root), { ...run, previous: Object.fromEntries([...previous].slice(-MAX_PREVIOUS)) });
    return run;
  });
}

// The run an agent's test claim rests on: the last one tagteam saw, when it ran the handoff's command (or any test
// command when the handoff names none). null when tagteam saw no such run, so nothing can be said either way.
export function runForClaim(root, tests) {
  if (!tests || tests.result === 'not_run') return null;
  const run = store.viewJson(file(root), null);
  if (!run) return null;
  const command = String(tests.command ?? '').trim() || run.command;
  const match = command === run.command ? run : run.previous?.[commandKey(command)];
  return match ? { command, ...snapshot(match) } : null;
}

const list = (items, max = 8) => items.slice(0, max).join(', ') + (items.length > max ? ` (+${items.length - max} more)` : '');

// Files that changed between the test run and the handoff's save. null when the code was the same.
export function changedAfterRun(root, h) {
  const r = h?.tests?.ran_on;
  const g = h?.fields_git || h?.git;
  if (!r || !g || h.tests.result === 'not_run') return null;
  if (r.head === g.head && r.diff_hash === g.diff_hash) return null;
  const files = new Set(g.dirty_files.filter((f) => !(r.dirty_files ?? []).includes(f)));
  if (r.head && g.head && r.head !== g.head) {
    for (const f of (tryGit(root, 'diff', '--name-only', r.head, g.head) ?? '').split('\n').filter(Boolean)) files.add(f);
  }
  return [...files];
}

export function staleTestsWarning(root, h) {
  const files = changedAfterRun(root, h);
  if (!files) return null;
  const r = h.tests.ran_on;
  const when = store.localTimestamp(r.at);
  const what = files.length ? `: ${list(files)}` : ' (files that were already modified were edited again)';
  return `The tests last ran at ${when} (\`${r.command}\`), and the code changed after that run${what}. ` +
    `The "${h.tests.result}" result was not produced by the current code: it may no longer hold, or fail for a different reason. Re-run all of the tests before relying on it.`;
}
