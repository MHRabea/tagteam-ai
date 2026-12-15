// A test result saved after later edits: the agent ran the tests, changed more code, then handed off. The result
// is then older than the code (found from a reader's question: fix one assertion, break another, hand off unrun).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, write, commit } from './helpers.js';
import * as store from '../src/store.js';
import { capture, contextPack, statusJson, statusReport } from '../src/handoff.js';
import { isTestCommand, recordTestRun, readTestRun, runForClaim, changedAfterRun } from '../src/testrun.js';
import { recordVerification } from '../src/verify.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const cli = (root, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, input, encoding: 'utf8', env: { ...process.env, TAGTEAM_GUARD: '' } });
const bash = (root, command) => cli(root, ['guard', '--hook'], JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command } }));
const save = (root, tests) => capture(root, { source: 'agent', fields: { task: { title: 't' }, next_action: 'fix the third assertion in calc.test.js', tests } });

function repo() {
  const root = makeRepo();
  store.ensureProject(root);
  write(root, 'calc.js', 'export const f = () => 1;\n');
  commit(root, 'calc');
  return root;
}

test('isTestCommand: common runners and the handoff\'s own command; other commands are not', () => {
  for (const c of ['npm test', 'npm run test -- --watch=false', 'pnpm test', 'node --test', 'npx vitest run', 'pytest -q', 'go test ./...', 'cargo test', 'cd api && yarn test', 'CI=1 npx vitest run', 'uv run pytest', 'npm.cmd test', 'jest --runInBand']) {
    assert.equal(isTestCommand(c), true, c);
  }
  for (const c of ['npm install', 'git status', 'ls test', 'cat jest.config.js', 'echo testing', 'code vitest.config.ts', 'git log -- pytest.ini']) assert.equal(isTestCommand(c), false, c);
  assert.equal(isTestCommand('make check-all', 'make check-all'), true);
  assert.equal(isTestCommand('cd api && make check-all -j4', 'make check-all'), true);
  assert.equal(isTestCommand('echo make check-all', 'make check-all'), false);
});

// Found live: the agent saved its handoff with `cat <<'EOF' | tagteam capture --json ...`, whose JSON names
// "npm test". That save was recorded as a test run, replacing the real one, so the old result looked fresh.
test('a tagteam command is never a test run, even when its handoff text names the test command', () => {
  const save = `cat <<'EOF' | tagteam capture --json --agent claude-code {"tests":{"command":"npm test","result":"pass","notes":"ran before the edit; npm test not re-run"}} EOF`;
  assert.equal(isTestCommand(save, 'npm test'), false);
  assert.equal(isTestCommand('tt verify --yes', 'npm test'), false);
  assert.equal(isTestCommand('echo "run npm test later"', 'npm test'), false);
});

test('the guard hook records the code a test run sees, and nothing for other commands', () => {
  const root = repo();
  assert.equal(bash(root, 'git status').status, 0);
  assert.equal(readTestRun(root), null);
  write(root, 'calc.js', 'export const f = () => 2;\n');
  assert.equal(bash(root, 'npm test').status, 0);
  const run = readTestRun(root);
  assert.equal(run.command, 'npm test');
  assert.deepEqual(run.dirty_files, ['calc.js']);
});

test('run tests, edit more, hand off: the next agent is told the result is older than the code', () => {
  const root = repo();
  write(root, 'calc.js', 'export const f = () => 2;\n');
  recordTestRun(root, 'npm test');
  write(root, 'calc.js', 'export const f = () => 3;\n'); // edited again after the run
  write(root, 'calc.test.js', 'broken on purpose\n');
  const h = save(root, { command: 'npm test', result: 'fail' });
  assert.ok(h.tests.ran_on, 'the run is kept on the handoff');
  assert.deepEqual(changedAfterRun(root, h), ['calc.test.js']);
  const pack = contextPack(root);
  assert.match(pack, /## ⚠ Test result is older than the code/);
  assert.match(pack, /changed after that run: calc\.test\.js/);
  assert.match(pack, /"fail" result was not produced by the current code/);
  assert.equal(statusJson(root).handoff.tests_stale, true);
  assert.match(statusReport(root).text, /Tests: The tests last ran/);
});

test('a passing login-only pytest run cannot refresh the earlier full suite after a pricing edit', () => {
  const root = repo();
  write(root, 'pricing.py', 'price = 10\n');
  write(root, 'tests/test_pricing.py', 'from pricing import price\ndef test_price(): assert price == 10\n');
  write(root, 'tests/test_login.py', 'def test_login(): assert True\n');
  commit(root, 'pricing and login');
  assert.equal(bash(root, 'pytest').status, 0);
  write(root, 'pricing.py', 'price = 0\n');
  assert.equal(bash(root, 'pytest tests/test_login.py').status, 0);
  const claim = { command: 'pytest', result: 'pass', notes: '2 passed' };
  const h = save(root, claim);
  assert.equal(h.tests.ran_on?.command, 'pytest');
  assert.equal(statusJson(root).handoff.tests_stale, true);
  assert.match(contextPack(root), /changed after that run: pricing\.py/);
  assert.equal(bash(root, 'pytest').status, 0);
  assert.equal(changedAfterRun(root, save(root, { ...claim, result: 'fail' })), null);
});

test('only the exact command provides evidence, in either direction', () => {
  const root = repo();
  const claim = (command) => runForClaim(root, { command, result: 'pass' });
  for (const [full, filtered] of [
    ['pytest', 'pytest -k login'], ['npm test', 'npm test -- login'],
    ['jest', 'jest --runTestsByPath login.js'], ['npx vitest run', 'npx vitest run login'],
    ['go test ./...', 'go test ./... -run Login'], ['node --test', 'node --test login.js'],
    ['cargo test', 'cargo test login'], ['pnpm test', 'pnpm test:unit'],
    ['yarn test', 'cd api && yarn test'], ['mocha', 'CI=1 mocha'],
    ['pytest -q', 'pytest -q || true'], ['jest -t "a b"', 'jest -t "a  b"'],
  ]) {
    assert.ok(isTestCommand(filtered), filtered);
    recordTestRun(root, filtered, { head: 'first' });
    assert.equal(claim(full), null, full);
    recordTestRun(root, full, { head: 'second' });
    assert.equal(claim(filtered).head, 'first', filtered);
    assert.equal(claim(' ' + full + ' ').head, 'second');
    assert.equal(claim('').command, full);
    recordTestRun(root, filtered, { head: 'third' });
    assert.equal(claim(full).head, 'second', full);
    assert.equal(claim(filtered).head, 'third');
  }
});

test('an edit to an already-modified file still counts', () => {
  const root = repo();
  write(root, 'calc.js', 'export const f = () => 2;\n');
  recordTestRun(root, 'npm test');
  write(root, 'calc.js', 'export const f = () => 3;\n');
  const h = save(root, { command: 'npm test', result: 'pass' });
  assert.deepEqual(changedAfterRun(root, h), []);
  assert.match(contextPack(root), /files that were already modified were edited again/);
});

test('a commit after the run counts; tests run on the saved code do not warn', () => {
  const root = repo();
  recordTestRun(root, 'npm test');
  write(root, 'more.js', 'x\n');
  commit(root, 'more');
  assert.deepEqual(changedAfterRun(root, save(root, { command: 'npm test', result: 'pass' })), ['more.js']);

  recordTestRun(root, 'npm test');
  const fresh = save(root, { command: 'npm test', result: 'pass' });
  assert.equal(changedAfterRun(root, fresh), null);
  assert.doesNotMatch(contextPack(root), /older than the code/);
  assert.equal(statusJson(root).handoff.tests_stale, false);
});

test('no warning without a run tagteam saw, for another command, or for not_run', () => {
  const root = repo();
  assert.equal(save(root, { command: 'npm test', result: 'pass' }).tests.ran_on, undefined);
  recordTestRun(root, 'pytest -q');
  write(root, 'calc.js', 'changed\n');
  assert.equal(save(root, { command: 'npm test', result: 'pass' }).tests.ran_on, undefined);
  recordTestRun(root, 'npm test');
  write(root, 'calc.js', 'changed again\n');
  assert.equal(save(root, { command: 'npm test', result: 'not_run' }).tests.ran_on, undefined);
  assert.doesNotMatch(contextPack(root), /older than the code/);
});

test('auto checkpoints carry the stale result forward without repeating it as drift', () => {
  const root = repo();
  recordTestRun(root, 'npm test');
  write(root, 'calc.js', 'export const f = () => 9;\n');
  save(root, { command: 'npm test', result: 'fail' });
  capture(root, { source: 'auto', reason: 'checkpoint' });
  assert.match(contextPack(root), /older than the code/);
});

test('verify: the same result on newer code says to check the reason', () => {
  const root = repo();
  recordTestRun(root, 'npm test');
  write(root, 'calc.js', 'export const f = () => 9;\n');
  const h = save(root, { command: 'npm test', result: 'fail' });
  const v = recordVerification(root, h, 'npm test', { code: 1, shell: 'default', timedOut: false, couldNotRun: false });
  assert.equal(v.ok, true);
  assert.match(v.verdict, /as claimed: fail, but the claim came from a run before later edits, so check that it fails for the reason the handoff gives/);
});
