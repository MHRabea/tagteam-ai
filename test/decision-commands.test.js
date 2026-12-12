// `tagteam decision list` and `remove`: before 0.8.1, "list" was saved as a decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const env = { ...process.env, TAGTEAM_HOME: tmp('tagteam-home-') };
delete env.TAGTEAM_TASK;
const root = makeRepo();
const run = (...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: root, env, encoding: 'utf8' });

test('list shows decisions instead of saving one named "list"', () => {
  assert.match(run('decision', 'list'), /No decisions saved/);
  run('decision', 'Use Postgres', '--why', 'we need transactions');
  run('decision', 'Keep the API stable');
  const out = run('decision', 'list');
  assert.match(out, /1\. \d{4}-\d\d-\d\d {2}Use Postgres\n {7}why: we need transactions\n {2}2\. .*Keep the API stable/);
  assert.equal(JSON.parse(run('decision', 'list', '--json')).length, 2);
});

test('remove deletes one by number and refuses a bad number', () => {
  assert.match(run('decision', 'remove', '1'), /Removed decision 1: Use Postgres/);
  assert.deepEqual(JSON.parse(run('decision', 'list', '--json')).map((d) => d.decision), ['Keep the API stable']);
  assert.throws(() => run('decision', 'remove', '9'), /No decision 9/);
  // With --why it is a decision, even if the text is "list".
  run('decision', 'list', '--why', 'a real decision about lists');
  assert.equal(JSON.parse(run('decision', 'list', '--json')).length, 2);
});
