// `tagteam delegate` against a fake Codex: the worktree and branch, the launch flags, and the checks tagteam
// makes afterwards (files changed, rule hits, scope, the user's test command) instead of trusting the delegate.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, makeRepo, write, commit } from './helpers.js';
import * as store from '../src/store.js';
import { git } from '../src/git.js';
import { buildProfile, saveProfile, writeConfig, readConfig } from '../src/profiles.js';
import { delegate, preflight, readDelegation, renderDelegation, delegateSettings, outOfScope, briefFields, branchFor, worktreeFor, headlessSpec } from '../src/delegate.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex-delegate.cjs', import.meta.url));
const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const win = process.platform === 'win32';
const quiet = () => {};

let env0;
let root;

function fakeCodexBin() {
  const dir = tmp('tagteam-dbin-');
  for (const name of ['codex', 'claude']) fakeAgent(dir, name);
  return dir;
}

function fakeAgent(dir, name) {
  fs.writeFileSync(path.join(dir, `${name}.js`), `require(${JSON.stringify(FAKE)});\n`);
  if (win) fs.writeFileSync(path.join(dir, `${name}.cmd`), `@node "%dp0%\\${name}.js" %*\r\n`);
  else fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "${path.join(dir, `${name}.js`)}" "$@"\n`, { mode: 0o755 });
}

const runs = () => fs.readFileSync(process.env.FAKE_DELEGATE_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const passCmd = `${JSON.stringify(process.execPath)} -e "process.exit(0)"`;
const failCmd = `${JSON.stringify(process.execPath)} -e "process.exit(1)"`;

beforeEach(() => {
  env0 = { ...process.env };
  process.env.TAGTEAM_HOME = tmp('tagteam-home-');
  process.env.PATH = `${fakeCodexBin()}${path.delimiter}${process.env.PATH}`;
  process.env.FAKE_DELEGATE_LOG = path.join(tmp('tagteam-dlog-'), 'runs.jsonl');
  process.env.FAKE_TAGTEAM_CLI = CLI;
  delete process.env.TAGTEAM_TASK;
  root = makeRepo();
  write(root, 'src/net/retry.js', 'export const backoff = (n) => 2 ** n;\n');
  write(root, 'src/payments/gateway.js', 'export const pay = () => {};\n');
  commit(root, 'code');
  store.ensureProject(root);
  saveProfile('codex', buildProfile('codex'), null);
});

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in env0)) delete process.env[k];
  Object.assign(process.env, env0);
});

test('settings: defaults, then profiles.json, then options', () => {
  assert.deepEqual(delegateSettings({}), { to: 'codex', timeoutMin: 30, sandbox: 'workspace-write' });
  const s = delegateSettings({ delegate: { test: 'npm test', to: 'openai' } }, { to: 'cx', timeoutMin: 5 });
  assert.equal(s.to, 'cx');
  assert.equal(s.test, 'npm test');
  assert.equal(s.timeoutMin, 5);
});

test('scope and brief helpers', () => {
  assert.deepEqual(outOfScope(['test/a.test.js', 'src/x.js'], ['test/**']), ['src/x.js']);
  assert.deepEqual(outOfScope(['src/x.js'], []), []);
  const f = briefFields('Add retry tests\nCover backoff()', ['test/**']);
  assert.equal(f.task.title, 'Add retry tests');
  assert.match(f.next_action, /Only change files matching: test\/\*\*/);
});

test("on Windows, worktrees stay out of the user's profile unless the repo is in it", () => {
  const at = (platform, userHome) => worktreeFor(root, 't', { platform, userHome });
  const usual = path.join(store.home(), 'worktrees', store.projectId(root), 't');
  const beside = path.join(path.dirname(root), '.tagteam-worktrees', store.projectId(root), 't');
  assert.equal(at('win32', store.home()), beside); // tagteam's data in the profile, the repo elsewhere
  assert.equal(at('win32', path.dirname(root)), usual); // both in the profile: no better place
  assert.equal(at('win32', tmp('tagteam-other-')), usual); // TAGTEAM_HOME already outside it
  assert.equal(at('linux', store.home()), usual);
  // Never inside another repo, where it would show up as an untracked folder.
  const nested = path.join(root, 'sub');
  assert.equal(worktreeFor(nested, 't', { platform: 'win32', userHome: store.home() }), path.join(store.home(), 'worktrees', store.projectId(nested), 't'));
});

test('preflight refuses before any branch exists', () => {
  assert.throws(() => preflight(root, { brief: '', taskId: 'x' }), /brief/);
  assert.throws(() => preflight(root, { brief: 'do it' }), /--task/);
  assert.throws(() => preflight(root, { brief: 'do it', taskId: 'x', to: 'nobody' }), /No profile named "nobody"/);
  saveProfile('mine', { agent: 'custom', command: 'mine' }, null);
  assert.throws(() => preflight(root, { brief: 'do it', taskId: 'x', to: 'mine' }), /runs Codex or Claude Code/);
  process.env.TAGTEAM_DELEGATED = '1';
  assert.throws(() => preflight(root, { brief: 'do it', taskId: 'x' }), /cannot delegate again/);
  delete process.env.TAGTEAM_DELEGATED;
  write(root, 'a.txt', 'changed\n');
  assert.throws(() => preflight(root, { brief: 'do it', taskId: 'x' }), /Commit or stash/);
  git(root, 'checkout', '--', 'a.txt');
  git(root, 'branch', branchFor('taken'));
  assert.throws(() => preflight(root, { brief: 'do it', taskId: 'taken' }), /already exists/);
});

test('delegating to Claude Code: headless, edits only, and it cannot delegate in turn', async () => {
  saveProfile('claude', buildProfile('claude'), null);
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'test/retry.test.js': 'x\n' });
  const r = await delegate(root, { brief: 'Add tests for backoff()', taskId: 'cl', to: 'claude', test: passCmd, log: quiet });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.agent, 'claude');
  const [run] = runs();
  assert.deepEqual(run.args.slice(0, 3), ['-p', '--permission-mode', 'acceptEdits']);
  assert.doesNotMatch(run.args.join(' '), /bypass|dangerously|Continue the task/);
  assert.equal(run.args.at(-2), '--mcp-config'); // it takes several files, so nothing may follow the one we pass
  assert.match(run.input, /Add tests for backoff\(\)/);
  assert.equal(run.env.TAGTEAM_DELEGATED, '1');
  assert.equal(process.env.TAGTEAM_DELEGATED, undefined);
  assert.equal(headlessSpec({ args: [] }, { test: 'npm test' }, 't', 'claude').args.includes('Bash(npm test)'), true);
  // The plugin's server names its tools differently, and the delegate must be able to save its handoff either way.
  for (const t of ['mcp__tagteam__save_handoff', 'mcp__plugin_tagteam_tagteam__save_handoff']) assert.equal(run.args.includes(t), true, t);

  process.env.FAKE_DELEGATE_WRITES = '{}';
  process.env.FAKE_DELEGATE_EXIT = '1';
  process.env.FAKE_DELEGATE_ERROR = '';
  const bad = await delegate(root, { brief: 'x', taskId: 'cl2', to: 'claude', log: quiet });
  assert.match(renderDelegation(bad), /last error: fake codex done/);
});

test('continue_in refuses without a profile or a handoff', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'codex-mcp-client', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], cwd: root, env: { ...process.env }, stderr: 'pipe' }));
  const say = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  try {
    assert.match(await say('continue_in', { to: 'claude' }), /no agent profile named "claude"/);
    assert.match(await say('continue_in', { to: 'codex' }), /no handoff yet/);
    // Called from Codex, a delegation goes to Claude Code unless it names another profile.
    assert.match(await say('delegate_task', { brief: 'x', task_id: 'from-codex' }), /No profile named "claude"/);
  } finally {
    await client.close();
  }
});

test('a clean delegation: own worktree and branch, headless Codex, measured result', async () => {
  // TAGTEAM_HOME behind a symlink, as macOS's temp folder (/var -> /private/var) and some home folders are: the
  // worktree's handoffs must land in one project whichever spelling of its path git and tagteam use.
  const real = tmp('tagteam-home-real-');
  const link = path.join(tmp('tagteam-home-link-'), 'home');
  fs.symlinkSync(real, link, win ? 'junction' : 'dir');
  process.env.TAGTEAM_HOME = link;
  saveProfile('codex', buildProfile('codex'), null);
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'test/retry.test.js': 'test("backoff", () => {});\n' });
  process.env.FAKE_DELEGATE_HANDOFF = JSON.stringify({
    task: { title: 'Retry tests' },
    completed: ['wrote test/retry.test.js'],
    next_action: 'Review and merge',
    tests: { command: 'npm test', result: 'pass' },
  });
  const r = await delegate(root, { brief: 'Add tests for backoff()', taskId: 'retry-tests', allowedPaths: ['test/**'], test: passCmd, log: quiet });

  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.state, 'done');
  assert.deepEqual(r.files, ['test/retry.test.js']);
  assert.equal(r.tests.actual, 'pass');
  assert.equal(r.tests.claimed, 'pass');
  assert.equal(r.handoff.next_action, 'Review and merge');

  const [run] = runs();
  assert.deepEqual(run.args.slice(0, 3), ['exec', '--sandbox', 'workspace-write']);
  assert.equal(fs.realpathSync(run.cwd), fs.realpathSync(r.worktree));
  assert.equal(run.env.TAGTEAM_TASK, 'retry-tests');
  assert.equal(run.args.at(-1), '-'); // the prompt comes on stdin
  assert.match(run.input, /Add tests for backoff\(\)/);

  // The caller's checkout is untouched; the work is committed on the delegate branch.
  assert.equal(fs.existsSync(path.join(root, 'test/retry.test.js')), false);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.match(git(root, 'diff', '--name-only', `${r.base}...${r.branch}`), /test\/retry\.test\.js/);

  assert.deepEqual(readDelegation(root, 'retry-tests'), r);
  assert.match(renderDelegation(r), /✓ tagteam delegate: codex finished "retry-tests"/);
});

test('rule hits, out-of-scope files and failing tests are caught, whatever the delegate claims', async () => {
  store.addConstraint(root, { text: 'Do not change the payment gateway', paths: ['src/payments/**'] });
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'test/retry.test.js': 'x\n', 'src/payments/gateway.js': 'export const pay = () => 1;\n' });
  process.env.FAKE_DELEGATE_HANDOFF = JSON.stringify({ task: { title: 't' }, next_action: 'merge', tests: { command: 'npm test', result: 'pass' } });
  const r = await delegate(root, { brief: 'Add retry tests', taskId: 'bad', allowedPaths: ['test/**'], test: failCmd, log: quiet });

  assert.equal(r.ok, false);
  assert.deepEqual(r.violations.map((v) => v.files), [['src/payments/gateway.js']]);
  assert.deepEqual(r.out_of_scope, ['src/payments/gateway.js']);
  assert.equal(r.tests.actual, 'fail');
  assert.match(r.tests.verdict, /claimed pass, but the tests FAIL/);
  const text = renderDelegation(r);
  assert.match(text, /touched protected paths/);
  assert.match(text, /Rule "Do not change the payment gateway"/);
  // The rule also reached the delegate's own context.
  assert.equal(store.readConstraints(r.worktree)[0].text, 'Do not change the payment gateway');
});

test('a delegate that exits with an error and changes nothing is reported, not trusted', async () => {
  process.env.FAKE_DELEGATE_EXIT = '3';
  const r = await delegate(root, { brief: 'Do something', taskId: 'noop', log: quiet });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems.slice(0, 2), ['exited with code 3', 'changed no files']);
  assert.equal(r.handoff, null);
  assert.match(renderDelegation(r), /No test command configured/);
});

test('a long brief and its scope reach Codex whole', async () => {
  const brief = `${'Do this and that. '.repeat(2000)}LAST REQUIREMENT`;
  await delegate(root, { brief, taskId: 'long', allowedPaths: ['test/**'], log: quiet });
  const [run] = runs();
  assert.ok(run.input.includes(brief));
  assert.match(run.input, /Only change files matching: test\/\*\*/);
  assert.ok(run.args.join(' ').length < 4000);
});

test("Codex's own error is in the report", async () => {
  process.env.FAKE_DELEGATE_EXIT = '1';
  process.env.FAKE_DELEGATE_ERROR = 'unexpected status 401 Unauthorized';
  const r = await delegate(root, { brief: 'x', taskId: 'login', log: quiet });
  assert.match(renderDelegation(r), /last error: ERROR: unexpected status 401 Unauthorized \(check the login/);
});

test('setup prepares the worktree before Codex; a failing or dirtying setup leaves nothing behind', async () => {
  const js = (code) => `${JSON.stringify(process.execPath)} -e "${code}"`;
  write(root, '.gitignore', 'deps\n');
  write(root, 'package-lock.json', '{}');
  commit(root, 'ignore');
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'b.txt': 'b\n' });
  const test = js("require('fs').readFileSync('deps')");
  const bare = await delegate(root, { brief: 'x', taskId: 'bare', test, log: quiet });
  assert.match(renderDelegation(bare), /Dependencies are not installed/);
  const r = await delegate(root, { brief: 'x', taskId: 'ready', setup: js("require('fs').writeFileSync('deps','1')"), test, log: quiet });
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.deepEqual(r.files, ['b.txt']);
  const before = runs().length;
  await assert.rejects(delegate(root, { brief: 'x', taskId: 'broken', setup: js('process.exit(1)'), log: quiet }), /setup command failed/);
  await assert.rejects(delegate(root, { brief: 'x', taskId: 'dirty', setup: js("require('fs').writeFileSync('junk','1')"), log: quiet }), /changed files in the repo \(junk\)/);
  assert.equal(runs().length, before); // Codex never started
  for (const id of ['broken', 'dirty']) {
    assert.equal(readDelegation(root, id), null);
    assert.doesNotThrow(() => preflight(root, { brief: 'x', taskId: id }));
  }
});

test('the test command comes from the user settings when none is passed', async () => {
  writeConfig({ ...readConfig(), delegate: { test: failCmd } });
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'b.txt': 'b\n' });
  const r = await delegate(root, { brief: 'Add b.txt', taskId: 'cfg-test', log: quiet });
  assert.equal(r.tests.command, failCmd);
  assert.equal(r.tests.actual, 'fail');
});

test('CLI: tagteam delegate exits 2 on problems and delegate status shows the record', () => {
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'src/payments/gateway.js': 'changed\n' });
  store.addConstraint(root, { text: 'Gateway is frozen', paths: ['src/payments/**'] });
  const r = spawnSync(process.execPath, [CLI, 'delegate', '--task', 'cli-run', '--', 'Change the gateway'], { cwd: root, env: process.env, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stdout, /Gateway is frozen/);
  const s = spawnSync(process.execPath, [CLI, 'delegate', 'status', 'cli-run'], { cwd: root, env: process.env, encoding: 'utf8' });
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /touched protected paths/);
});

test('MCP: an agent starts a delegation itself and reads the result', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'test/x.test.js': 'x\n' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp'], cwd: root, env: { ...process.env }, stderr: 'pipe' });
  const client = new Client({ name: 'test-agent', version: '0.0.0' });
  await client.connect(transport);
  const say = async (name, args) => (await client.callTool({ name, arguments: args })).content[0].text;
  try {
    assert.match(await say('delegate_task', { brief: 'Add x tests', task_id: 'Bad Id' }).catch((e) => e.message), /task_id|Invalid/);
    assert.match(await say('delegate_task', { brief: 'Add x tests', task_id: 'mcp-run', allowed_paths: ['test/**'] }), /started on branch tagteam\/delegate\/mcp-run/);
    let status = '';
    for (let i = 0; i < 100 && !/finished|✗/.test(status); i++) {
      await new Promise((r) => setTimeout(r, 100));
      status = await say('delegate_status', { task_id: 'mcp-run' });
    }
    assert.match(status, /✓ tagteam delegate: codex finished "mcp-run"/);
    assert.match(status, /test\/x\.test\.js/);
    // A second start with the same name is refused before anything runs.
    assert.match(await say('delegate_task', { brief: 'again', task_id: 'mcp-run' }), /Not started: Branch tagteam\/delegate\/mcp-run already exists/);
    assert.match(await say('delegate_status', { task_id: 'nothing' }), /No delegation named "nothing"/);
  } finally {
    await client.close();
  }
});

test('a hook checkpoint from the delegate\'s session is not reported as its handoff', async () => {
  process.env.FAKE_DELEGATE_WRITES = JSON.stringify({ 'test/cp.test.js': 'x\n' });
  process.env.FAKE_DELEGATE_CHECKPOINT = '1';
  try {
    const r = await delegate(root, { brief: 'Add a checkpoint test', taskId: 'cp', log: quiet });
    assert.equal(r.handoff, null);
    assert.match(renderDelegation(r), /saved no handoff of its own/);
    assert.doesNotMatch(renderDelegation(r), /Delegate's next step/);
  } finally {
    delete process.env.FAKE_DELEGATE_CHECKPOINT;
  }
});
