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
  for (const k of ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_DESKTOP_APP_VERSION', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE']) delete env[k];
  const preference = (...args) => execFileSync(process.execPath, [cli, 'destination', ...args], { env, cwd, encoding: 'utf8' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], cwd,
    env }));
  try {
    const request = async (args) => (await client.callTool({ name: 'continue_in', arguments: args })).content[0].text;
    assert.match(await request({ to: 'claude', destination: 'desktop' }), /No local handoff/);
    assert.match(await request({ to: 'claude' }), /no agent profile/);
    assert.match(preference('claude', 'desktop'), /claude: desktop/);
    assert.match(preference(), /codex: auto \(.*now terminal\)\s+claude: desktop/);
    assert.match(await request({ to: 'claude' }), /No local handoff/);
    assert.match(await request({ to: 'claude', destination: 'terminal' }), /no agent profile/);
    assert.match(await request({ to: 'claude2' }), /no agent profile/);
    assert.match(preference('claude', 'terminal'), /claude: terminal/);
    assert.match(await request({ to: 'claude' }), /no agent profile/);
  } finally {
    await client.close();
  }
});
test('without a preference, a desktop session hands off to the desktop app and a terminal to a terminal', async () => {
  const { hostApp } = await import('../src/host.js');
  const store = await import('../src/store.js');
  assert.equal(hostApp({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }), 'claude');
  assert.equal(hostApp({ CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' }), 'codex');
  assert.equal(hostApp({ CLAUDE_CODE_ENTRYPOINT: 'cli' }), null);
  const prev = process.env.TAGTEAM_HOME;
  process.env.TAGTEAM_HOME = tmp('dest-home-');
  try {
    const root = tmp('dest-repo-');
    assert.equal(store.handoffDestination(root, 'codex', 'claude'), 'desktop');
    assert.equal(store.handoffDestination(root, 'codex', null), 'terminal');
    assert.equal(store.handoffDestination(root, 'codex2', 'claude'), 'terminal', 'named profiles are terminal profiles');
    store.writeSettings(root, { codexDestination: 'terminal' });
    assert.equal(store.handoffDestination(root, 'codex', 'claude'), 'terminal', 'a saved preference wins');
  } finally {
    if (prev === undefined) delete process.env.TAGTEAM_HOME;
    else process.env.TAGTEAM_HOME = prev;
  }
});

test('a desktop session that stopped on a usage limit opens the other AI once, only with auto-switch on', async () => {
  const { limitSwitchTo } = await import('../src/host.js');
  const store = await import('../src/store.js');
  assert.equal(limitSwitchTo('claude', { autoSwitch: true }, true), 'codex');
  assert.equal(limitSwitchTo('codex', { autoSwitch: true }, true), 'claude');
  assert.equal(limitSwitchTo('claude', { autoSwitch: false }, true), null);
  assert.equal(limitSwitchTo('claude', { autoSwitch: true }, false), null);
  assert.equal(limitSwitchTo(null, { autoSwitch: true }, true), null, 'a terminal session uses tt run instead');
  const prev = process.env.TAGTEAM_HOME;
  process.env.TAGTEAM_HOME = tmp('once-home-');
  try {
    const root = tmp('once-repo-');
    assert.equal(store.firstForSession(root, 'limit-switch', 's1'), true);
    assert.equal(store.firstForSession(root, 'limit-switch', 's1'), false);
    assert.equal(store.firstForSession(root, 'limit-switch', 's2'), true);
  } finally {
    if (prev === undefined) delete process.env.TAGTEAM_HOME;
    else process.env.TAGTEAM_HOME = prev;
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

test('an agent tagteam launches in a terminal does not look like it runs in a desktop app', async () => {
  const { cleanEnv } = await import('../src/launcher.js');
  const { hostApp } = await import('../src/host.js');
  const env = cleanEnv({ CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop', PATH: 'x' }, { agent: 'codex' });
  assert.equal(hostApp(env), null);
  assert.equal(env.PATH, 'x');
});
