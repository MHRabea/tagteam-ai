import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { makeRepo, write } from './helpers.js';
import { git, gitState } from '../src/git.js';
import { buildHandoff, capture, contextPack, statusJson } from '../src/handoff.js';
import { recordTestRun } from '../src/testrun.js';
import * as store from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fields = title => ({ task: { title }, next_action: 'Review pricing', known_issues: ['blocked'], pending_checks: [{ check: 'pricing' }] });
const handoff = (root, title) => buildHandoff({ source: 'agent', agent: 'desktop', reason: 'manual', fields: fields(title), git: gitState(root) });
const filename = (root, id) => path.join(store.inboxDir(root), id + '.json');
// Real CLI and MCP processes. Inject only the filesystem failure, even on
// machines where ACLs cannot be changed. No dependency on system permissions.
const denied = code => ['--import', 'data:text/javascript,' + encodeURIComponent(`
  import fs from 'node:fs';
  const mkdir = fs.mkdirSync;
  fs.mkdirSync = (p, ...args) => {
    if (String(p).startsWith(process.env.TAGTEAM_HOME))
      throw Object.assign(new Error('read only'), { path:p, code:'${code}' });
    return mkdir(p, ...args);
  };`)];
const run = (root, args, code, input) => execFileSync(process.execPath, [...(code ? denied(code) : []), cli, ...args],
  { cwd: root, encoding: 'utf8', input: input && JSON.stringify(input) });
async function connect(root, code) {
  const client = new Client({ name: 'sync-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [...(code ? denied(code) : []), cli, 'mcp'], cwd: root, env: { ...process.env }, stderr: 'pipe' }));
  return client;
}
async function call(client, name, args = {}) {
  const response = await client.callTool({ name, arguments: args });
  assert.ok(!response.isError, response.content[0].text);
  return response.content[0].text;
}

test('A/C: CLI reads default, queues consecutive saves and restores exact pending IDs before writable resume', () => {
  const root = makeRepo();
  run(root, ['capture', '--json', '--agent', 'claude-code'], null, fields('original'));
  assert.match(run(root, ['resume'], 'EPERM'), /original/);
  for (const code of ['EACCES', 'EPERM']) {
    const receipt = run(root, ['capture', '--json', '--agent', 'codex'], code, fields('desktop-' + code));
    assert.match(receipt, /queued/);
    const id = receipt.split(' ')[2].split('.')[0];
    assert.match(run(root, ['restore', id], code), new RegExp('desktop-' + code));
    assert.match(run(root, ['resume'], code), new RegExp('desktop-' + code));
  }
  assert.equal(git(root, 'status', '--porcelain'), '');
  const dry = JSON.parse(run(root, ['sync', '--dry-run', '--json']));
  assert.equal(dry.pending, 2);
  assert.equal(dry.latest.source, 'pending');
  assert.match(run(root, ['resume']), /desktop-EPERM/);
  assert.equal(store.listHandoffs(root).length, 3);
  assert.equal(store.latestHandoff(root).agent, 'codex');
  assert.equal(JSON.parse(run(root, ['sync', '--status', '--json'])).pending, 0);
});

test('B: stdio MCP without registration writes, local updates and writable startup plus live tool calls', async () => {
  const root = makeRepo();
  let client = await connect(root, 'EPERM');
  try {
    assert.equal((await client.listTools()).tools.length, 10);
    assert.match(await call(client, 'save_handoff', fields('pending MCP')), /queued/);
    assert.match(await call(client, 'add_decision', { decision: 'Keep billing isolated' }), /queued/);
    assert.match(await call(client, 'add_constraint', { text: 'Keep auth stable' }), /queued/);
    assert.match(await call(client, 'update_memory', { content: 'Local memory' }), /queued/);
    const pack = await call(client, 'get_context');
    for (const word of ['pending MCP', 'Keep billing isolated', 'Keep auth stable', 'Local memory']) assert.ok(pack.includes(word), word);
    assert.match(await call(client, 'list_handoffs'), /pending MCP/);
  } finally { await client.close(); }
  client = await connect(root);
  try {
    assert.match(await call(client, 'get_context'), /pending MCP/);
    assert.match(store.readMemory(root), /Local memory/);
    for (const op of ['get_history', 'list_handoffs', 'get_context', 'save_handoff']) {
      const q = store.queueHandoff(root, handoff(root, op));
      await call(client, op, op === 'save_handoff' ? fields('after') : {});
      assert.ok(!fs.existsSync(filename(root, q.id)), op);
    }
  } finally { await client.close(); }
});

test('D/F: older replay cannot rewind latest or duplicate decisions after a cleanup failure', t => {
  const root = makeRepo();
  store.ensureProject(root);
  const old = store.queueHandoff(root, handoff(root, 'older'), { decisions: [{ decision: 'Keep' }], constraints: [{ text: 'Rule' }] });
  const fresh = store.saveHandoff(root, handoff(root, 'newer'));
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, 'unlinkSync', p => {
    if (p === filename(root, old.id)) throw Object.assign(new Error('interrupted'), { code: 'EPERM' });
    return unlink(p);
  });
  assert.equal(store.synchronize(root).moved, 0);
  assert.ok(fs.existsSync(filename(root, old.id)));
  mock.mock.restore();
  assert.equal(store.synchronize(root).moved, 1);
  assert.equal(store.latestHandoff(root).id, fresh.id);
  assert.equal(store.listHandoffs(root).length, 2);
  assert.equal(store.readDecisions(root).length, 1);
  assert.equal(store.readConstraints(root).length, 1);
  assert.equal(store.readHandoff(root, old.id).created_at, old.created_at);
});

test('E: concurrent CLI saves from two processes survive concurrent imports', async () => {
  const root = makeRepo();
  function child(args, title) {
    return new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [...(title ? denied('EACCES') : []), cli, ...args], { cwd: root });
      let errors = '';
      p.stderr.on('data', s => errors += s);
      p.stdout.resume();
      p.on('error', reject);
      p.on('close', code => code ? reject(new Error(errors)) : resolve());
      p.stdin.end(title && JSON.stringify(fields(title)));
    });
  }
  await Promise.all(['one','two'].map(title => child(['capture','--json'], title)));
  await Promise.all([child(['sessions']), child(['sessions'])]);
  assert.deepEqual(store.listSessionHandoffs(root).map(h => h.task.title).sort(), ['one','two']);
});

test('timestamp collisions, redaction, named tasks, checkout binding and malformed entries', () => {
  const root = makeRepo(), other = makeRepo();
  const h = handoff(root, 'test');
  const a = store.queueHandoff(root, { ...h, next_action: 'token=FAKE_SECRET_123456789' });
  const b = store.queueHandoff(root, { ...h, task_id: 'billing' });
  const c = store.queueHandoff(root, h);
  assert.equal(c.id, h.id + '-6');
  const raw = fs.readFileSync(filename(root, a.id), 'utf8');
  assert.doesNotMatch(raw, /FAKE_SECRET/);
  write(other, '.tagteam/inbox/.gitignore', '*\n');
  write(other, '.tagteam/inbox/' + a.id + '.json', raw);
  write(other, '.tagteam/inbox/bad.json', '{');
  assert.equal(store.synchronize(other).errors.length, 2);
  assert.equal(store.latestHandoff(other), null);
  assert.equal(store.latestHandoff(root).id, c.id);
  assert.equal(store.latestHandoff(root, 'billing').id, b.id);
  assert.equal(store.listHandoffs(root).length, 3);
});

test('queued capture retains stale evidence, later drift and history preferences', t => {
  const root = makeRepo();
  store.ensureProject(root);
  store.writeSettings(root, { history: false });
  recordTestRun(root, 'pytest');
  write(root, 'pricing.py', 'changed');
  const mkdir = fs.mkdirSync;
  const mock = t.mock.method(fs, 'mkdirSync', (p, ...args) => {
    if (p === store.projectDir(root)) throw Object.assign(new Error('blocked'), { code: 'EACCES', path: p });
    return mkdir(p, ...args);
  });
  const h = capture(root, { source: 'agent', recent_user_messages: ['private'], fields: { ...fields('stale'), tests: { result: 'pass', command: 'pytest' } } });
  assert.ok(h.queued);
  assert.equal(h.recent_user_messages, undefined);
  mock.mock.restore();
  write(root, 'other.js', 'drift');
  assert.equal(statusJson(root).handoff.tests_stale, true);
  assert.match(contextPack(root), /other\.js/);
  assert.deepEqual(store.latestHandoff(root).git, h.git);
});

test('late latest.json failure and retry preserve one ID, including decisions', t => {
  const root = makeRepo();
  store.ensureProject(root);
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to.endsWith('latest.json')) throw Object.assign(new Error('blocked'), { code: 'EPERM', path: to });
    return rename(from, to);
  });
  const saved = capture(root, { source: 'agent', fields: { ...fields('late'), decisions: [{ decision: 'Verify' }] } });
  assert.equal(saved.queued, true);
  mock.mock.restore();
  assert.equal(store.synchronize(root).moved, 1);
  assert.deepEqual(store.listHandoffs(root), [saved.id]);
  assert.equal(store.latestHandoff(root).id, saved.id);
  assert.equal(store.readDecisions(root).length, 1);
});

test('legacy 0.9.7 envelope, corrupt sibling and interrupted temp file', () => {
  const root = makeRepo();
  const h = handoff(root, 'legacy');
  write(root, '.tagteam/inbox/.gitignore', '*\n');
  write(root, '.tagteam/inbox/' + h.id + '.json', JSON.stringify({ handoff: { ...h, transcript_path: 'outside.jsonl' } }));
  write(root, '.tagteam/inbox/partial.json.tmp', '{');
  write(root, '.tagteam/inbox/traversal.json', JSON.stringify({ handoff: { ...h, id: '../escape' } }));
  const result = store.synchronize(root);
  assert.equal(result.moved, 1);
  assert.equal(result.errors.length, 1);
  assert.equal(store.latestHandoff(root).transcript_path, undefined);
  assert.deepEqual(store.listHandoffs(root), [h.id]);
});

// Found in CI (Windows, Node 20): two saves created the inbox at once, and the second read .gitignore between the
// first one's create and write. It is now written whole and renamed into place; an empty one is still refused.
test('the inbox .gitignore is never left empty or half-made', () => {
  const root = makeRepo();
  store.queueHandoff(root, handoff(root, 'one'));
  const dir = store.inboxDir(root);
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '*\n');
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('.gitignore')), ['.gitignore']);
  store.queueHandoff(root, handoff(root, 'two'));
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('.gitignore')), ['.gitignore']);
  const other = makeRepo();
  write(other, '.tagteam/inbox/.gitignore', '');
  assert.throws(() => store.queueHandoff(other, handoff(other, 'x')), /Git-ignored/);
});

test('refuses tracked inbox, unsafe ignore and redirected directory', t => {
  const root = makeRepo();
  const h = handoff(root, 'private');
  write(root, '.tagteam/inbox/.gitignore', '!*.json\n');
  assert.throws(() => store.queueHandoff(root, h), /Git-ignored/);
  git(root, 'add', '-f', '.tagteam/inbox/.gitignore');
  assert.throws(() => store.queueHandoff(root, h), /tracked/);
  const other = makeRepo();
  const target = path.join(other, 'target');
  fs.mkdirSync(target);
  const link = path.join(other, '.tagteam');
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (e) {
    if (e.code !== 'EPERM') throw e;
    t.diagnostic('Sandbox denied symlink creation. Simulating lstat of a redirected directory.');
    const stat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (p, ...args) => p === link ? { isDirectory: () => false } : stat(p, ...args));
  }
  assert.throws(() => store.queueHandoff(other, h), /Unsafe/);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('a competing memory edit blocks replay instead of overwriting newer data', t => {
  const root = makeRepo();
  store.ensureProject(root);
  const mkdir = fs.mkdirSync;
  const mock = t.mock.method(fs, 'mkdirSync', (p, ...args) => {
    if (p === store.projectDir(root)) throw Object.assign(new Error('blocked'), { code: 'EROFS', path: p });
    return mkdir(p, ...args);
  });
  const q = store.updateProject(root, { content: 'offline notes', mode: 'replace' });
  mock.mock.restore();
  store.writeMemory(root, 'another author');
  assert.equal(store.synchronize(root).moved, 0);
  assert.equal(store.readMemory(root), 'another author');
  assert.ok(fs.existsSync(filename(root, q.id)));
});

test('startup alone imports a queued record, and sessions on a different task stay separate', async () => {
  const root = makeRepo();
  const q = store.queueHandoff(root, { ...handoff(root, 'private task'), task_id: 'beta' });
  const client = await connect(root);
  try {
    await client.listTools();
    assert.ok(!fs.existsSync(filename(root, q.id)));
    assert.doesNotMatch(await call(client, 'get_context'), /private task/);
    assert.match(await call(client, 'get_context', { task_id: 'beta' }), /private task/);
    assert.match(run(root, ['sessions', '--task', 'beta']), /private task/);
    assert.doesNotMatch(run(root, ['sessions', '--task', 'alpha']), /private task/);
  } finally { await client.close(); }
});

test('same ID with different persisted content stays pending without overwriting or creating duplicates', () => {
  const root = makeRepo();
  store.ensureProject(root);
  const q = store.queueHandoff(root, handoff(root, 'offline'));
  const f = path.join(store.projectDir(root), 'handoffs', q.id + '.json');
  store.writeJson(f, { ...q, task: { title: 'existing' } });
  const result = store.synchronize(root);
  assert.equal(result.moved, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(store.readJson(f).task.title, 'existing');
  assert.ok(fs.existsSync(filename(root, q.id)));
  assert.deepEqual(store.listHandoffs(root), [q.id]);
});
