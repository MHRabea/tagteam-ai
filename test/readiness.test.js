// The setup check at session start (0.9.4): signed-out accounts and untrusted Codex hooks, said up front.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, makeRepo } from './helpers.js';
import { setupNotes, codexHooksUntrusted, writeAccountStatus, accountStatus } from '../src/readiness.js';

test('untrusted Codex hooks are reported; trusted ones are not; no hooks file, nothing to say', () => {
  const root = makeRepo();
  const codexHome = tmp('codex-home-');
  assert.equal(codexHooksUntrusted(root, { codexHome }), false, 'no .codex/hooks.json');
  fs.mkdirSync(path.join(root, '.codex'));
  const hooks = path.join(root, '.codex', 'hooks.json');
  fs.writeFileSync(hooks, '{}');
  assert.equal(codexHooksUntrusted(root, { codexHome }), true, 'no config.toml');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), `[hooks.state]\n\n[hooks.state.'${hooks.toUpperCase()}:stop:0:0']\ntrusted_hash = "sha256:x"\n`);
  assert.equal(codexHooksUntrusted(root, { codexHome }), true, 'only another event is trusted');
  fs.appendFileSync(path.join(codexHome, 'config.toml'), `\n[hooks.state.'${hooks}:session_start:0:0']\ntrusted_hash = "sha256:y"\n`);
  assert.equal(codexHooksUntrusted(root, { codexHome }), false);
});

test('signed-out accounts come from the cache, and the note names how to fix it', () => {
  const prev = process.env.TAGTEAM_HOME;
  process.env.TAGTEAM_HOME = tmp('ready-home-');
  try {
    assert.deepEqual(accountStatus(), { stale: true, signedOut: [] });
    writeAccountStatus([{ n: 'claude', signedIn: true }, { n: 'codex', signedIn: false }, { n: 'gemini', signedIn: false, missing: true }]);
    const status = accountStatus();
    assert.equal(status.stale, false);
    assert.deepEqual(status.signedOut, ['codex']);
    const notes = setupNotes(makeRepo(), { status, untrusted: false });
    assert.match(notes, /## Setup check/);
    assert.match(notes, /tt auth codex/);
    assert.equal(setupNotes(makeRepo(), { status: { signedOut: [] }, untrusted: false }), '');
    assert.equal(accountStatus(Date.now() + 13 * 3600_000).stale, true);
  } finally {
    if (prev === undefined) delete process.env.TAGTEAM_HOME;
    else process.env.TAGTEAM_HOME = prev;
  }
});

test('setup asks once about auto-switch, only when both AIs are signed-in profiles', async () => {
  const { askAutoSwitch } = await import('../src/accounts.js');
  const { writeConfig, readConfig } = await import('../src/profiles.js');
  const prev = process.env.TAGTEAM_HOME;
  process.env.TAGTEAM_HOME = tmp('auto-home-');
  try {
    let asked = 0;
    const ask = async () => (asked++, true);
    const quiet = { interactive: true, ask, log: () => {} };
    writeConfig({ profiles: { claude: { agent: 'claude' } }, chain: ['claude'] });
    assert.equal(await askAutoSwitch(quiet), undefined, 'one AI only: nothing to switch to');
    writeConfig({ profiles: { claude: { agent: 'claude' }, codex: { agent: 'codex' } }, chain: ['claude', 'codex'] });
    assert.equal(await askAutoSwitch({ ...quiet, interactive: false }), undefined, 'no terminal to ask in');
    assert.equal(await askAutoSwitch(quiet), true);
    assert.equal(readConfig().autoSwitch, true);
    assert.equal(await askAutoSwitch(quiet), true);
    assert.equal(asked, 1, 'asked once');
  } finally {
    if (prev === undefined) delete process.env.TAGTEAM_HOME;
    else process.env.TAGTEAM_HOME = prev;
  }
});
