import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp, write } from './helpers.js';
import { spawnBackground } from '../src/background.js';

// ref(): the launcher unrefs the process, and these tests must wait for it.
const closed = (child) => new Promise((resolve) => child.on('exit', resolve) && child.ref());

test('a background process gets its arguments unchanged and its exit code back', async () => {
  const dir = tmp('tagteam-bg-');
  write(dir, 'args.cjs', "require('fs').writeFileSync('out.json', JSON.stringify(process.argv.slice(2))); process.exit(3);\n");
  const args = ['--task', 't', '--', '--looks-like-a-flag', 'two\nlines "quoted" \\ and\\'];
  const code = await closed(spawnBackground([path.join(dir, 'args.cjs'), ...args], { cwd: dir, stdio: 'ignore' }));
  assert.equal(code, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')), args);
});

test('on Windows, commands run by a background process open no window', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp('tagteam-bg-');
  write(dir, 'probe.ps1', `$w = Add-Type -PassThru -Name W -Namespace P -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'
[string]$w::IsWindowVisible($w::GetConsoleWindow())
`);
  // No windowsHide here, like most of the commands a delegation runs.
  write(dir, 'run.cjs', "const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'probe.ps1'], { encoding: 'utf8' }); require('fs').writeFileSync('out.txt', r.stdout + r.stderr);\n");
  await closed(spawnBackground([path.join(dir, 'run.cjs')], { cwd: dir, stdio: 'ignore' }));
  assert.equal(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8').trim(), 'False');
});
