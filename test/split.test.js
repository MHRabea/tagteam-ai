// `tt split` (0.9.4): one task divided between Claude Code and Codex, each piece on its own branch, merged if it passed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmp, makeRepo, write, commit } from './helpers.js';
import * as store from '../src/store.js';
import { buildProfile, saveProfile } from '../src/profiles.js';
import { parsePlan, overlaps, checkPlan, assign, splitAgents, runSplit, mergeSplit, splitStatus, planPrompt } from '../src/split.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex-delegate.cjs', import.meta.url));
const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const win = process.platform === 'win32';
const quiet = () => {};
let env0;
let root;

function fakeBin() {
  const dir = tmp('tagteam-sbin-');
  for (const name of ['codex', 'claude']) {
    fs.writeFileSync(path.join(dir, `${name}.js`), `require(${JSON.stringify(FAKE)});\n`);
    if (win) fs.writeFileSync(path.join(dir, `${name}.cmd`), `@node "%dp0%\\${name}.js" %*\r\n`);
    else fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "${path.join(dir, `${name}.js`)}" "$@"\n`, { mode: 0o755 });
  }
  return dir;
}

beforeEach(() => {
  env0 = { ...process.env };
  process.env.TAGTEAM_HOME = tmp('tagteam-home-');
  process.env.PATH = `${fakeBin()}${path.delimiter}${process.env.PATH}`;
  process.env.FAKE_DELEGATE_LOG = path.join(tmp('tagteam-slog-'), 'runs.jsonl');
  process.env.FAKE_TAGTEAM_CLI = CLI;
  // CI runners have no git identity; the merge commit needs one.
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
  delete process.env.TAGTEAM_TASK;
  root = makeRepo();
  write(root, 'src/calc.js', 'module.exports = {};\n');
  commit(root, 'code');
  store.ensureProject(root);
  saveProfile('claude', buildProfile('claude'), null);
  saveProfile('codex', buildProfile('codex'), null);
});

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in env0)) delete process.env[k];
  Object.assign(process.env, env0);
});

test('the plan is read from the reply, even with text around it', () => {
  const plan = { pieces: [{ title: 'a', brief: 'b', paths: ['src/a.js'] }] };
  assert.deepEqual(parsePlan(`Here you go:\n${JSON.stringify(plan)}\nDone.`), plan);
  assert.equal(parsePlan('no plan'), null);
  assert.match(planPrompt('add sub'), /The task: add sub/);
});

test('pieces that could change the same file are refused', () => {
  assert.equal(overlaps('src/a.js', 'src/a.js'), true);
  assert.equal(overlaps('src/**', 'src/a.js'), true);
  assert.equal(overlaps('src/api/**', 'src/ui/**'), false);
  assert.equal(overlaps('src/a.js', 'src/b.js'), false);
  const piece = (title, paths) => ({ title, brief: `do ${title}`, paths });
  assert.throws(() => checkPlan({ pieces: [piece('a', ['src/a.js'])] }), /could not split/);
  assert.throws(() => checkPlan({ pieces: [piece('a', ['src/**']), piece('b', ['src/b.js'])] }), /both change/);
  assert.throws(() => checkPlan({ pieces: [piece('a', ['../x']), piece('b', ['src/b.js'])] }), /inside the repo/);
  assert.throws(() => checkPlan({ pieces: [piece('a', []), piece('b', ['src/b.js'])] }), /no paths/);
  assert.equal(checkPlan({ pieces: [piece('a', ['src/a.js']), piece('b', ['src/b.js'])] }).length, 2);
});

test('pieces alternate between Claude Code and Codex; one AI alone cannot split', () => {
  assert.deepEqual(splitAgents(), ['claude', 'codex']);
  assert.deepEqual(assign([{}, {}, {}], ['claude', 'codex']).map((p) => p.to), ['claude', 'codex', 'claude']);
  assert.throws(() => splitAgents({ profiles: { claude: buildProfile('claude'), claude2: buildProfile('claude2', { account: true }) } }), /both Claude Code and Codex/);
});

test('both pieces run on their own branches; merge takes the ones that passed', async () => {
  process.env.FAKE_DELEGATE_WRITES_BY_BRIEF = JSON.stringify({
    PIECE_ONE: { 'src/sub.js': 'module.exports = (a, b) => a - b;\n' },
    PIECE_TWO: { 'docs/sub.md': '# subtract\n' },
  });
  const pieces = assign(checkPlan({ pieces: [
    { title: 'code', brief: 'PIECE_ONE write subtract', paths: ['src/sub.js'] },
    { title: 'docs', brief: 'PIECE_TWO document it', paths: ['docs/**'] },
  ] }), splitAgents());
  const passCmd = `${JSON.stringify(process.execPath)} -e "process.exit(0)"`;
  const { results } = await runSplit(root, 'sub', 'add subtract', pieces, { test: passCmd, log: quiet });
  assert.deepEqual(results.map((r) => r.ok), [true, true], JSON.stringify(results.map((r) => r.problems)));
  assert.deepEqual(results.map((r) => r.to), ['claude', 'codex']);
  assert.match(splitStatus(root, 'sub'), /1\. code \(claude\)[\s\S]*2\. docs \(codex\)/);
  const { merged, skipped, tests } = mergeSplit(root, 'sub', { log: quiet });
  assert.equal(merged.length, 2);
  assert.equal(tests, 'pass', 'the merged result is tested');
  assert.match(execFileSync('git', ['log', '-4', '--format=%s'], { cwd: root, encoding: 'utf8' }), /tagteam delegate: code/, 'commit titled by the piece');
  assert.equal(skipped.length, 0);
  assert.ok(fs.existsSync(path.join(root, 'src', 'sub.js')));
  assert.ok(fs.existsSync(path.join(root, 'docs', 'sub.md')));
});

test('a piece that strays outside its files is not merged', async () => {
  process.env.FAKE_DELEGATE_WRITES_BY_BRIEF = JSON.stringify({
    PIECE_ONE: { 'src/sub.js': 'x\n' },
    PIECE_TWO: { 'docs/sub.md': '# subtract\n', 'src/calc.js': 'changed\n' },
  });
  const pieces = assign(checkPlan({ pieces: [
    { title: 'code', brief: 'PIECE_ONE', paths: ['src/sub.js'] },
    { title: 'docs', brief: 'PIECE_TWO', paths: ['docs/**'] },
  ] }), splitAgents());
  const { results } = await runSplit(root, 'sub2', 'add subtract', pieces, { log: quiet });
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  const { merged, skipped } = mergeSplit(root, 'sub2', { log: quiet });
  assert.equal(merged.length, 1);
  assert.match(skipped[0], /outside the allowed paths/);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'calc.js'), 'utf8'), 'module.exports = {};\n');
  await assert.rejects(runSplit(root, 'sub2', 'again', pieces, { log: quiet }), /already exists/);
});
