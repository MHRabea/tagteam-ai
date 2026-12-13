// Fake `codex` for the delegate tests. Run as `codex exec ...` in the delegate's worktree, it:
//   - appends { args, cwd, env, input (stdin) } to FAKE_DELEGATE_LOG,
//   - writes the files in FAKE_DELEGATE_WRITES (JSON { "rel/path": "content" }),
//   - saves a handoff through `tagteam capture --json` when FAKE_DELEGATE_HANDOFF holds its JSON,
//   - saves a hook-style checkpoint (`tagteam capture --auto`) when FAKE_DELEGATE_CHECKPOINT is set,
//   - exits with FAKE_DELEGATE_EXIT (default 0).
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (!process.env.FAKE_DELEGATE_LOG) process.exit(0); // `node --test` may load files under test/

const cwd = process.cwd();
const env = {};
for (const k of ['TAGTEAM_ROOT', 'TAGTEAM_TASK', 'TAGTEAM_PROVIDER_KEY', 'TAGTEAM_DELEGATED']) if (process.env[k] !== undefined) env[k] = process.env[k];
const stdin = fs.readFileSync(0, 'utf8');
fs.appendFileSync(process.env.FAKE_DELEGATE_LOG, JSON.stringify({ args: process.argv.slice(2), cwd, env, input: stdin }) + '\n');

// FAKE_DELEGATE_WRITES_BY_BRIEF: { "marker": { "rel/path": "content" } }, used when the brief contains the marker.
const input = stdin;
let writes = JSON.parse(process.env.FAKE_DELEGATE_WRITES || '{}');
for (const [marker, files] of Object.entries(JSON.parse(process.env.FAKE_DELEGATE_WRITES_BY_BRIEF || '{}'))) if (input.includes(marker)) writes = files;
for (const [rel, content] of Object.entries(writes)) {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), content);
}
if (process.env.FAKE_DELEGATE_HANDOFF) {
  const r = spawnSync(process.execPath, [process.env.FAKE_TAGTEAM_CLI, 'capture', '--json', '--agent', 'fake-codex'], {
    cwd, env: process.env, input: process.env.FAKE_DELEGATE_HANDOFF, encoding: 'utf8',
  });
  if (r.status !== 0) process.stderr.write(r.stderr);
}
if (process.env.FAKE_DELEGATE_CHECKPOINT) {
  const r = spawnSync(process.execPath, [process.env.FAKE_TAGTEAM_CLI, 'capture', '--auto', '--reason', 'checkpoint'], {
    cwd, env: process.env, input: '{}', encoding: 'utf8',
  });
  if (r.status !== 0) process.stderr.write(r.stderr);
}
if (process.env.FAKE_DELEGATE_ERROR) process.stderr.write(`ERROR: ${process.env.FAKE_DELEGATE_ERROR}\n`);
process.stdout.write('fake codex done\n');
process.exit(Number(process.env.FAKE_DELEGATE_EXIT || 0));
