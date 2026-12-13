import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers.js';
import { git, gitRoot } from '../src/git.js';
import * as store from '../src/store.js';
import { desktopDraft, openDesktop } from '../src/desktop.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const folder = 'D:\\Work & docs\\# Cairo + مصر%';
const h = { id: '2026-12-13T10-00-23-790Z', task_id: 'billing', next_action: 'private notes' };
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('MCP desktop can reach handoff lookup without a profile, default still requires one', async () => {
  const cwd = tmp('desktop-mcp-');
  git(cwd, 'init', '-q');
  const client = new Client({ name: 'desktop-test', version: '1' });
  const env = { ...process.env, TAGTEAM_HOME: tmp('empty-desktop-') };
  const preference = (...args) => execFileSync(process.execPath, [cli, 'destination', ...args], { env, cwd, encoding: 'utf8' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], cwd,
    env }));
  try {
    const request = async (args) => (await client.callTool({ name: 'continue_in', arguments: args })).content[0].text;
    assert.match(await request({ to: 'claude', destination: 'desktop' }), /No local handoff/);
    assert.match(await request({ to: 'claude' }), /no agent profile/);
    assert.match(preference('claude', 'desktop'), /claude: desktop/);
    assert.match(preference(), /codex: terminal\s+claude: desktop/);
    assert.match(await request({ to: 'claude' }), /No local handoff/);
    assert.match(await request({ to: 'claude', destination: 'terminal' }), /no agent profile/);
    assert.match(await request({ to: 'claude2' }), /no agent profile/);
    assert.match(preference('claude', 'terminal'), /claude: terminal/);
    assert.match(await request({ to: 'claude' }), /no agent profile/);
  } finally {
    await client.close();
  }
});
for (const [to, target, pathKey, promptKey] of [
  ['codex', 'codex://threads/new', 'path', 'prompt'],
  ['claude', 'claude://code/new', 'folder', 'q'],
]) {
  test(to + ' desktop targets local project with a pinned continuation', () => {
    const { url, prompt } = desktopDraft(to, folder, h);
    assert.ok(url.startsWith(target + '?'));
    const params = new URL(url).searchParams;
    assert.equal(params.get(pathKey), folder);
    assert.equal(params.get(promptKey), prompt);
    assert.match(prompt, /git rev-parse/);
    assert.ok(prompt.includes('tagteam restore ' + h.id + ' --task billing'));
    assert.doesNotMatch(prompt, /private notes/);
    assert.deepEqual([...params.keys()], [pathKey, promptKey]);
  });
}

test('the draft asks the agent to save its own handoff (Codex Work mode runs no tagteam hook)', () => {
  const codex = desktopDraft('codex', folder, h).prompt;
  assert.match(codex, /save_handoff/);
  assert.ok(codex.includes('tagteam capture --json --agent codex --task billing'));
  assert.ok(desktopDraft('claude', folder, h).prompt.includes('tagteam capture --json --agent claude-code --task billing'));
  assert.ok(desktopDraft('codex', folder, { ...h, task_id: undefined }).prompt.endsWith('--agent codex.'));
});

test('desktop refuses unsupported profiles, missing handoffs and unsafe IDs', () => {
  assert.throws(() => desktopDraft('codex2', folder, h), /Choose/);
  assert.throws(() => desktopDraft('claude', folder), /No local/);
  assert.throws(() => desktopDraft('claude', folder, { id: 'x && echo' }), /Invalid/);
});

test('app preview separates named and unnamed saves without a terminal profile', async () => {
  const dir = tmp('desktop-');
  git(dir, 'init', '-q');
  const root = gitRoot(dir);
  store.ensureProject(root, '');
  store.saveHandoff(root, { ...h, created_at: new Date().toISOString(), task_id: undefined, id: 'first' });
  store.saveHandoff(root, { ...h, created_at: new Date().toISOString() });
  const preview = (...args) => execFileSync(process.execPath, [cli, 'app', ...args, '--repo', root, '--dry-run'],
    { encoding: 'utf8', env: { ...process.env, TAGTEAM_TASK: undefined, TAGTEAM_DELEGATED: undefined } });
  assert.match(preview('codex'), /restore first here/);
  assert.match(preview('claude', '--task', 'billing'), /--task billing/);
  await assert.rejects(openDesktop('codex', root, 'absent', true), /No local/);
});

test('a pending desktop draft restores its original named handoff after another save', () => {
  const cwd = tmp('pinned-desktop-');
  git(cwd, 'init', '-q');
  const run = (args, input) => execFileSync(process.execPath, [cli, ...args], {
    cwd, input, encoding: 'utf8', env: { ...process.env, TAGTEAM_TASK: undefined, TAGTEAM_DELEGATED: undefined },
  });
  const save = next => run(['capture', '--json', '--task', 'billing'], JSON.stringify({
    task: { title: 'Calculator' }, next_action: next,
  }));
  save('Implement modulo');
  const draft = run(['app', 'codex', '--dry-run', '--task', 'billing']);
  const command = draft.match(/Run tagteam (restore [\w-]+ --task billing) here/);
  assert.ok(command);
  save('Implement division');
  const restored = run(command[1].split(' '));
  assert.match(restored, /Implement modulo/);
  assert.doesNotMatch(restored, /Implement division/);
});
