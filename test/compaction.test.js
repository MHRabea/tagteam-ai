// After compaction: the same session goes on, so the context it gets back says what it had before and what the
// compaction summary dropped, instead of "where the last session stopped".
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { capture, contextPack } from '../src/handoff.js';
import { compactSummary, mentioned } from '../src/compaction.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
let root;

beforeEach(() => {
  process.env.TAGTEAM_HOME = tmp('tagteam-home-');
  delete process.env.TAGTEAM_TASK;
  root = makeRepo();
  store.ensureProject(root);
});

const jsonl = (lines) => {
  const f = path.join(tmp('tagteam-tr-'), 'session.jsonl');
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return f;
};
const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
const assistant = (...content) => ({ type: 'assistant', message: { role: 'assistant', content } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
const done = (id, content, is_error) => user([{ type: 'tool_result', tool_use_id: id, content, is_error }]);

// A session that worked on retries, then compacted. Its summary keeps the retry work but drops the rule about the
// public API, the open "Add tests" step and the unfinished refund check.
const COMPACTED = (summary = 'Summary: the user asked to add retry with backoff to src/fetch.js. Wrote src/retry.js; wiring it into fetch.js.') => jsonl([
  user('Add retry with backoff to src/fetch.js'),
  assistant(use('1', 'TodoWrite', { todos: [{ content: 'Write retry.js', status: 'completed' }, { content: 'Wire it into fetch.js', status: 'in_progress' }, { content: 'Add tests for backoff', status: 'pending' }] })),
  done('1', 'ok'),
  assistant(use('2', 'Write', { file_path: 'src/retry.js' })),
  done('2', 'ok'),
  assistant(use('3', 'Bash', { command: 'npm test' })),
  done('3', 'TypeError: delay is not a function', true),
  { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted' },
  user(summary, { isCompactSummary: true }),
]);

const COMPACTED_SHELL = () => jsonl([
  user('Add retry with backoff to src/fetch.js'),
  assistant(use('1', 'Bash', { command: 'cat > src/retry.js <<EOF' })),
  done('1', 'ok'),
  user('Summary: retry with backoff.', { isCompactSummary: true }),
]);

function setup(file) {
  store.addConstraint(root, { text: 'Never change the public API of fetch.js' });
  capture(root, { source: 'agent', reason: 'manual', agent: 'claude-code', fields: {
    task: { title: 'Retry with backoff' }, next_action: 'Wire retry into fetch.js',
    pending_checks: [{ check: 'Refund flow on the sandbox', why: 'needs the sandbox' }],
  } });
  capture(root, { reason: 'precompact', agent: 'claude-code', session_id: 's1', transcript_path: file });
}

test('reads the compaction summary from a Claude Code transcript', () => {
  assert.match(compactSummary(COMPACTED()), /retry with backoff/);
  assert.equal(compactSummary(jsonl([user('hi')])), null);
  assert.equal(compactSummary(path.join(tmp('tagteam-none-'), 'missing.jsonl')), null);
});

test('an item counts as kept when most of its words are in the summary', () => {
  assert.equal(mentioned('Wiring retry into fetch.js next', 'Wire it into fetch.js'), true);
  assert.equal(mentioned('Wrote src/retry.js', 'Never change the public API of fetch.js'), false);
});

test('after compaction: same session, what it had, and what the summary dropped', () => {
  const file = COMPACTED();
  setup(file);
  const pack = contextPack(root, { compacted: { transcript: file } });
  assert.match(pack, /## Context was just compacted/);
  assert.match(pack, /same session/);
  assert.doesNotMatch(pack, /Where the last session stopped|cut off during/);
  assert.match(pack, /The user's last request:\*\* Add retry with backoff/);
  assert.match(pack, /- \[x\] Write retry\.js\n- \[>\] Wire it into fetch\.js\n- \[ \] Add tests for backoff/);
  assert.match(pack, /Files edited:\*\* src\/retry\.js/);
  assert.match(pack, /npm test — TypeError: delay is not a function/);

  const dropped = pack.split('The compaction summary left these out')[1] ?? '';
  assert.match(dropped, /Rule: Never change the public API of fetch\.js/);
  assert.match(dropped, /Open step: Add tests for backoff/);
  assert.match(dropped, /Not checked yet: Refund flow on the sandbox/);
  assert.doesNotMatch(dropped, /Wire it into fetch\.js|Add retry with backoff/, 'kept by the summary');
  assert.ok(pack.indexOf('Context was just compacted') < pack.indexOf('## Constraints'), 'shown first');
});

test('a summary that kept everything says so', () => {
  const file = COMPACTED('Retry with backoff in src/fetch.js. Rule: never change the public API of fetch.js. Wire it into fetch.js, then add tests for backoff. Refund flow on the sandbox not checked.');
  setup(file);
  const pack = contextPack(root, { compacted: { transcript: file } });
  assert.match(pack, /mentions every rule, open step and unfinished check/);
  assert.doesNotMatch(pack, /left these out/);
});

test('no readable summary (Codex encrypts its own): open steps here, rules and checks once, below', () => {
  const file = jsonl([
    user('Add retry with backoff to src/fetch.js'),
    assistant(use('1', 'update_plan', { plan: [{ step: 'Add tests for backoff', status: 'pending' }] })),
    { type: 'compacted', payload: { message: '', replacement_history: [] } },
  ]);
  setup(file);
  const compacted = { transcript: file };
  const pack = contextPack(root, { compacted });
  assert.match(pack, /cannot be read here\. The rules and unfinished checks below still apply/);
  assert.match(pack, /### Open steps of the plan\n- Open step: Add tests for backoff/);
  assert.equal(pack.match(/Refund flow on the sandbox/g).length, 1, 'the check is listed once');
  assert.equal(compacted.checkLater, false);
});

test('history off: no transcript is read, but rules and checks are still listed', () => {
  const file = COMPACTED();
  setup(file);
  store.writeSettings(root, { history: false });
  const pack = contextPack(root, { compacted: { transcript: file } });
  assert.match(pack, /Context was just compacted/);
  assert.doesNotMatch(pack, /Add retry with backoff|What this session had/);
  assert.match(pack, /Never change the public API/);
});

test('the SessionStart hook with source "compact" gives the after-compaction context', () => {
  const file = COMPACTED();
  setup(file);
  const run = (source) => spawnSync(process.execPath, [CLI, 'resume', '--hook'], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ cwd: root, session_id: 's1', transcript_path: file, source }),
    env: { ...process.env, TAGTEAM_GUARD: '' },
  }).stdout;
  assert.match(run('compact'), /Context was just compacted[\s\S]*left these out/);
  assert.doesNotMatch(run('startup'), /Context was just compacted/);
});

test('Claude Code writes the summary after the hook: checked on the next prompt, once', () => {
  const lines = (summary) => [
    JSON.stringify(user('Add retry with backoff to src/fetch.js')),
    ...(summary ? [JSON.stringify(user(summary, { isCompactSummary: true }))] : []),
  ].join('\n') + '\n';
  const file = path.join(tmp('tagteam-tr-'), 'session.jsonl');
  fs.writeFileSync(file, lines(null));
  setup(file);
  const cli = (args, input) => spawnSync(process.execPath, [CLI, ...args], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ cwd: root, session_id: 's1', transcript_path: file, ...input }),
    env: { ...process.env, TAGTEAM_GUARD: '' },
  }).stdout;

  const start = cli(['resume', '--hook'], { source: 'compact' });
  assert.match(start, /not written yet\. tagteam compares it with your rules and open checks when the next message comes in/);
  assert.match(start, /Uncommitted files|What this session had/);

  // Not written yet at the next prompt either: nothing said, still pending.
  assert.equal(cli(['capture', '--auto', '--reason', 'prompt'], { prompt: 'go on' }), '');
  fs.writeFileSync(file, lines('Summary: retry with backoff in src/fetch.js.'));
  const next = cli(['capture', '--auto', '--reason', 'prompt'], { prompt: 'go on' });
  assert.match(next, /left these out — they still apply/);
  assert.match(next, /Rule: Never change the public API of fetch\.js/);
  assert.match(next, /Not checked yet: Refund flow on the sandbox/);
  assert.equal(cli(['capture', '--auto', '--reason', 'prompt'], { prompt: 'and again' }), '', 'only once');
});

test('no edit calls (the agent wrote files through the shell): the uncommitted files are listed', () => {
  fs.writeFileSync(path.join(root, 'b.txt'), 'new\n');
  const file = COMPACTED();
  setup(file);
  const pack = contextPack(root, { compacted: { transcript: COMPACTED_SHELL() } });
  assert.match(pack, /Uncommitted files:\*\* b\.txt/);
});
