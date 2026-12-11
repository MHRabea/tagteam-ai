import { spawn } from 'node:child_process';

// Runs one child and waits for it. Windows only; see spawnBackground.
const HIDDEN_HOST = `require('node:child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', windowsHide: true })
  .on('error', (e) => { console.error(e.message); process.exitCode = 1; })
  .on('exit', (code) => { process.exitCode = code ?? 1; });`;

// Start `node ...args` so that it outlives this process. On Windows that takes a detached process, which has no
// console, so every command it ran (git, the tests, Codex) would flash a console window of its own. The detached
// process therefore only starts the real one, with a hidden console that everything below it shares.
export function spawnBackground(args, opts, platform = process.platform) {
  const real = platform === 'win32' ? ['-e', HIDDEN_HOST, '--', ...args] : args;
  const child = spawn(process.execPath, real, { ...opts, detached: true, windowsHide: true });
  child.unref();
  return child;
}
