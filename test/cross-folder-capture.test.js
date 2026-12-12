// A session that started in one repo and ran commands in another must not save its conversation there (0.8.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp, makeRepo } from './helpers.js';
import * as store from '../src/store.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const env = { ...process.env };
delete env.TAGTEAM_TASK;

const claudeTranscript = (cwd, text) => {
  const file = path.join(tmp('tagteam-tx-'), 's.jsonl');
  const line = (type, role, content) => JSON.stringify({ type, cwd, sessionId: 's1', message: { role, content } });
  fs.writeFileSync(file, [line('user', 'user', text), line('assistant', 'assistant', [{ type: 'text', text: `reply to ${text}` }])].join('\n') + '\n');
  return file;
};
const codexTranscript = (cwd, text) => {
  const file = path.join(tmp('tagteam-tx-'), 'rollout.jsonl');
  const rows = [
    { type: 'session_meta', payload: { id: 'c1', cwd } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};
const hookCapture = (root, transcript, prompt, agent) =>
  execFileSync(process.execPath, [CLI, 'capture', '--auto', '--reason', 'prompt', ...(agent ? ['--agent', agent] : [])], {
    cwd: root, env, encoding: 'utf8',
    input: JSON.stringify({ cwd: root, session_id: 's1', transcript_path: transcript, prompt, hook_event_name: 'UserPromptSubmit' }),
  });

test('a Claude Code session from another repo leaves git state only', () => {
  const home = makeRepo();
  const other = makeRepo();
  hookCapture(other, claudeTranscript(home, 'secret plans for project A'), 'secret plans for project A');
  const h = store.latestHandoff(other);
  assert.ok(h, 'a git-state checkpoint is still saved');
  assert.equal(h.transcript_path, undefined);
  assert.equal(h.recent_user_messages, undefined);
  assert.doesNotMatch(JSON.stringify(h), /project A/);
});

test('a session that started inside the repo (or a subfolder) is saved as before', () => {
  const root = makeRepo();
  fs.mkdirSync(path.join(root, 'sub'));
  const file = claudeTranscript(path.join(root, 'sub'), 'add multiply');
  hookCapture(root, file, 'add multiply');
  const h = store.latestHandoff(root);
  assert.equal(h.transcript_path, file);
  assert.match(JSON.stringify(h.recent_user_messages), /add multiply/);
});

test('Codex sessions are checked by their session_meta folder', () => {
  const home = makeRepo();
  const other = makeRepo();
  hookCapture(other, codexTranscript(home, 'codex talk about A'), 'codex talk about A', 'codex');
  assert.doesNotMatch(JSON.stringify(store.latestHandoff(other)), /talk about A/);
  hookCapture(home, codexTranscript(home, 'codex talk about A'), 'codex talk about A', 'codex');
  assert.match(JSON.stringify(store.latestHandoff(home).recent_user_messages), /talk about A/);
});
