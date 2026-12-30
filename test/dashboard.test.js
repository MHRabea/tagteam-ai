import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeRepo, write, commit, tmp } from './helpers.js';
import * as store from '../src/store.js';
import { capture } from '../src/handoff.js';
import { git } from '../src/git.js';
import { sessionsOf, sessionState, repoStatus, dashboardRoots, serveDashboard, prepareEnv } from '../src/dashboard.js';
import { markRunning, runningAgents } from '../src/running.js';
import { detectLimit } from '../src/transcript.js';

const MIN = 60_000;
const fields = { task: { title: 'Fix <b>retries</b>', acceptance: [] }, completed: ['a'], in_progress: [], next_action: 'Add the retry test in a.test.js', known_issues: [], decisions: [], constraints: [], tests: { command: 'npm test', result: 'pass' } };
const kinds = (r) => r.attention.map((a) => a.kind);

test('a session is working, waiting for the user, stopped on a limit, or quiet', () => {
  const now = Date.now();
  const file = path.join(tmp('tt-dash-'), 't.jsonl');
  const says = (text, minutesAgo) => {
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text }] } }) + '\n');
    const at = new Date(now - minutesAgo * MIN);
    fs.utimesSync(file, at, at);
  };
  const state = (reason, savedAgo) => sessionState({ reason, file, last: new Date(now - savedAgo * MIN).toISOString() }, now);
  says('Working on it', 1);
  assert.equal(state('prompt', 120).state, 'working', 'a long turn: the transcript still changes');
  assert.equal(state('checkpoint', 1).state, 'turn');
  assert.equal(state('session_end', 1).state, 'ended');
  assert.equal(state('checkpoint', 60).state, 'working', 'new writes after the last save');
  says('Working on it', 20);
  assert.equal(state('prompt', 120).state, 'quiet');
  const reopened = state('checkpoint', 600);
  assert.deepEqual([reopened.state, Math.round((now - reopened.at) / MIN)], ['turn', 600], 'reopening an old session is not activity');
  says("You've hit your usage limit. Resets 5pm", 21);
  assert.equal(state('prompt', 120).state, 'limit');
});

test('the end of a large transcript is enough to see a limit', () => {
  const file = path.join(tmp('tt-dash-'), 'big.jsonl');
  const last = JSON.stringify({ type: 'assistant', isApiErrorMessage: true, message: { content: [{ type: 'text', text: "You've hit your usage limit" }] } });
  fs.writeFileSync(file, `${JSON.stringify({ x: 'y'.repeat(5000) })}\n${last}\n`);
  assert.ok(detectLimit(file, 1000));
  assert.equal(detectLimit(file, 1000), detectLimit(file));
});

test('saves are grouped into sessions, newest first', () => {
  const at = (n) => new Date(Date.UTC(2026, 0, 1, 0, 100 - n)).toISOString();
  const s = sessionsOf([
    { created_at: at(1), agent: 'claude', source: 'agent', reason: 'manual', task: { title: 'New' } },
    { created_at: at(2), agent: 'claude-code', reason: 'prompt', session_id: 'b' },
    { created_at: at(3), agent: 'codex', reason: 'checkpoint', session_id: 'a', task: { title: 'Old' } },
    { created_at: at(4), agent: 'claude-code', reason: 'prompt', session_id: 'b' },
  ]);
  assert.deepEqual(s.map((x) => [x.agent, x.title, x.saves]), [['claude', 'New', 1], ['claude-code', null, 2], ['codex', 'Old', 1]]);
});

test('a repo row: task, tests that no longer hold, touched rules, and no conversation', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Leave pay alone', paths: ['pay/**'] });
  capture(root, { source: 'agent', reason: 'manual', agent: 'claude', fields });
  capture(root, { reason: 'checkpoint', agent: 'claude-code', session_id: 's1', recent_user_messages: ['my private words'] });
  let r = repoStatus(root);
  assert.deepEqual([r.title, r.tests.result, r.tests.changed, r.state, kinds(r)], [fields.task.title, 'pass', false, 'turn', ['turn']]);
  assert.ok(!JSON.stringify(r).includes('private words'));

  write(root, 'pay/x.js', 'x\n');
  r = repoStatus(root);
  assert.equal(r.tests.changed, true);
  assert.deepEqual(kinds(r), ['turn', 'rule']);
  assert.ok(r.drift.length);
});

test('an agent opened by tagteam run is listed until it exits, a dead one is not', () => {
  const root = makeRepo();
  store.ensureProject(root);
  const closed = markRunning(root, { profile: 'codex2', agent: 'codex' });
  assert.deepEqual(runningAgents(root).map((r) => r.profile), ['codex2']);
  assert.deepEqual([repoStatus(root).state, repoStatus(root).running[0].agent], ['open', 'Codex']);
  const file = path.join(store.projectDir(root), 'running', '1.json');
  store.writeJson(file, { pid: process.pid, profile: 'old', started_at: '2020-01-01T00:00:00Z' });
  assert.equal(runningAgents(root).length, 1, 'a process number from before the last restart');
  closed();
  assert.equal(runningAgents(root).length, 0);
});

test('a delegation needs the user until its branch is merged or deleted', () => {
  const root = makeRepo();
  store.ensureProject(root);
  git(root, 'branch', 'tagteam/delegate/t1');
  write(root, 'b.txt', 'b');
  const main = git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  git(root, 'checkout', '-q', 'tagteam/delegate/t1');
  commit(root, 'work');
  git(root, 'checkout', '-q', main);
  store.writeJson(path.join(store.projectDir(root), 'delegations', 't1.json'), { task_id: 't1', to: 'codex', state: 'finished', ok: true, branch: 'tagteam/delegate/t1' });
  assert.deepEqual(repoStatus(root).delegations.map((d) => d.state), ['done']);
  git(root, 'merge', '-q', 'tagteam/delegate/t1');
  assert.deepEqual(repoStatus(root).delegations, []);
});

test('a deleted repo is left out, and looking never takes git\'s lock', () => {
  const root = makeRepo();
  store.ensureProject(root);
  assert.ok(dashboardRoots().some((r) => r.root === root));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  assert.ok(!dashboardRoots().some((r) => r.root === root));
  const env = { TAGTEAM_TASK: 't' };
  prepareEnv(env);
  assert.deepEqual(env, { GIT_OPTIONAL_LOCKS: '0' });
});

test('the server answers only its own address, read only', async () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', reason: 'manual', agent: 'claude', fields });
  const { url, close } = await serveDashboard();
  const get = (u, { method = 'GET', host } = {}) => new Promise((resolve, reject) => {
    const req = http.request(u, { method, headers: host ? { host } : {} }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c)).on('end', () => resolve({ code: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject).end();
  });
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{24}\/$/);
    const page = await get(url);
    assert.equal(page.code, 200);
    const nonce = /script-src 'nonce-([^']+)'/.exec(page.headers['content-security-policy'])[1];
    assert.ok(page.body.includes(`<script nonce="${nonce}">`) && !page.body.includes('{{nonce}}'));
    assert.equal((await get(url, { host: 'evil.example' })).code, 403);
    assert.equal((await get(new URL('/', url))).code, 404);
    assert.equal((await get(url.replace(/\/[\w-]+\/$/, `/${'x'.repeat(24)}/data`))).code, 404);
    assert.equal((await get(url, { method: 'POST' })).code, 405);
    let data;
    for (let i = 0; i < 100 && !data?.ready; i++) {
      data = JSON.parse((await get(`${url}data`)).body);
      if (!data.ready) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(data.ready && data.repos.some((r) => r.root === root && r.title === fields.task.title), JSON.stringify(data).slice(0, 300));
  } finally {
    await close();
  }
});
