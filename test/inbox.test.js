// Codex Work mode (ChatGPT desktop app) lets the agent write only inside the project: a save that cannot reach
// tagteam's data folder is queued in .tagteam/inbox and moved into place by the next run that can write (0.9.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

// Deny writes to a folder; returns a function that allows them again, or null if writes still work (root on POSIX).
function readOnly(dir) {
  let undo;
  if (process.platform === 'win32') {
    const who = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
    execFileSync('icacls', [dir, '/deny', `${who}:(OI)(CI)(WD,AD)`], { stdio: 'ignore' });
    undo = () => execFileSync('icacls', [dir, '/remove:d', who], { stdio: 'ignore' });
  } else {
    // POSIX permissions are not inherited: lock every folder, deepest last so the walk can still read them.
    const dirs = [dir, ...fs.readdirSync(dir, { recursive: true }).map((n) => path.join(dir, String(n)))
      .filter((f) => fs.statSync(f).isDirectory())];
    for (const d of [...dirs].reverse()) fs.chmodSync(d, 0o500);
    undo = () => dirs.forEach((d) => fs.chmodSync(d, 0o700));
  }
  const deepest = process.platform === 'win32' ? dir
    : [dir, ...fs.readdirSync(dir, { recursive: true }).map((n) => path.join(dir, String(n)))].filter((f) => fs.statSync(f).isDirectory()).at(-1);
  try {
    fs.writeFileSync(path.join(deepest, 'probe'), '');
    fs.rmSync(path.join(deepest, 'probe'));
    undo();
    return null;
  } catch {
    return undo;
  }
}

const run = (args, root, env, input) =>
  execFileSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', input, env: Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([k]) => k !== 'TAGTEAM_TASK')) });

test('a save that cannot reach the data folder is queued in the repo, then imported', (t) => {
  const root = makeRepo();
  const home = tmp('tagteam-home-');
  const env = { TAGTEAM_HOME: home };
  delete process.env.TAGTEAM_TASK;
  run(['init'], root, env);
  run(['constraint', 'Do not edit package.json'], root, env);
  const undo = readOnly(home);
  if (!undo) return t.skip('cannot make a folder read-only here');
  let out;
  try {
    const fields = { task: { title: 'Calculator' }, completed: ['Added power'], next_action: 'Review power',
      tests: { command: 'npm test', result: 'pass' }, decisions: [{ decision: 'Throw TypeError for fractions' }] };
    out = run(['capture', '--json', '--agent', 'codex'], root, env, JSON.stringify(fields));
  } finally {
    undo();
  }
  assert.match(out, /queued in \.tagteam\/inbox/);
  const inbox = path.join(root, '.tagteam', 'inbox');
  const queued = fs.readdirSync(inbox).filter((n) => n.endsWith('.json'));
  assert.equal(queued.length, 1);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), '', 'git does not list the inbox');

  // The next run that can write moves it into place.
  const pack = run(['resume'], root, env);
  assert.match(pack, /Added power/);
  assert.match(pack, /Review power/);
  assert.deepEqual(fs.readdirSync(inbox), ['.gitignore'], 'keep the ignore rule in place for concurrent writers');
  assert.match(run(['decision', 'list'], root, env), /Throw TypeError/);
});

test('an invalid queued file is retained, not imported', () => {
  const root = makeRepo();
  const env = { TAGTEAM_HOME: tmp('tagteam-home-') };
  run(['init'], root, env);
  const inbox = path.join(root, '.tagteam', 'inbox');
  fs.mkdirSync(inbox, { recursive: true });
  fs.writeFileSync(path.join(inbox, '.gitignore'), '*\n');
  fs.writeFileSync(path.join(inbox, 'bad.json'), JSON.stringify({ handoff: { id: '../x', created_at: 'now' } }));
  run(['resume'], root, env);
  assert.ok(fs.existsSync(path.join(inbox, 'bad.json')));
  assert.equal(JSON.parse(run(['sync', '--status', '--json'], root, env)).invalid, 1);
});
