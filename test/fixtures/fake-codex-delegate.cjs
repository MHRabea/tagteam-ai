// Fake `codex` for the delegate tests. Run as `codex exec ...` in the delegate's worktree, it:
//   - appends { args, cwd, env } to FAKE_DELEGATE_LOG,
//   - writes the files in FAKE_DELEGATE_WRITES (JSON { "rel/path": "content" }),
//   - saves a handoff through `tagteam capture --json` when FAKE_DELEGATE_HANDOFF holds its JSON,
//   - exits with FAKE_DELEGATE_EXIT (default 0).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.env.FAKE_DELEGATE_LOG) process.exit(0); // `node --test` may load files under test/

const cwd = process.cwd();
const env = {};
for (const k of ['TAGTEAM_ROOT', 'TAGTEAM_TASK', 'TAGTEAM_PROVIDER_KEY']) if (process.env[k] !== undefined) env[k] = process.env[k];
fs.appendFileSync(process.env.FAKE_DELEGATE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd, env }) + '\n');

for (const [rel, content] of Object.entries(JSON.parse(process.env.FAKE_DELEGATE_WRITES || '{}'))) {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), content);
}
if (process.env.FAKE_DELEGATE_HANDOFF) {
  const r = spawnSync(process.execPath, [process.env.FAKE_TAGTEAM_CLI, 'capture', '--json', '--agent', 'fake-codex'], {
    cwd, env: process.env, input: process.env.FAKE_DELEGATE_HANDOFF, encoding: 'utf8',
  });
  if (r.status !== 0) process.stderr.write(r.stderr);
}
process.stdout.write('fake codex done\n');
process.exit(Number(process.env.FAKE_DELEGATE_EXIT || 0));
