// tagteam for OpenCode, written by `tagteam install opencode`. OpenCode loads every file in .opencode/plugins/.
//
// - After each tool call that can change files, and when a turn ends (session.idle), it saves a tagteam checkpoint:
//   git state and the last handoff's fields, no model call. A session that stops without warning still leaves a
//   handoff at most one step old. (`opencode run` exits as soon as the session is idle, so the per-tool save is the
//   one that always lands.)
// - Before compaction it saves again and adds tagteam's context (task, next step, rules) to the compaction prompt,
//   so the summary keeps them.
import { spawn } from 'node:child_process';

// Tools that can change files. Read-only tools (read, grep, glob, list, webfetch) are skipped.
const WRITES = /^(edit|write|patch|multiedit|bash|apply_patch)$/i;

const run = (args, { cwd, input = '', timeoutMs = 30_000 } = {}) =>
  new Promise((resolve) => {
    let out = '';
    let child;
    try {
      // tagteam is an npm shim (tagteam.cmd) on Windows, which only a shell can start.
      child = spawn('tagteam', args, { cwd, shell: process.platform === 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve('');
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => resolve(''));
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });

const capture = (directory, reason, sessionID) =>
  run(['capture', '--auto', '--agent', 'opencode', '--reason', reason], {
    cwd: directory,
    input: JSON.stringify({ session_id: sessionID ?? null, cwd: directory }),
  });

export const Tagteam = async ({ directory }) => ({
  'tool.execute.after': async (input) => {
    if (WRITES.test(input?.tool ?? '')) await capture(directory, 'checkpoint', input.sessionID);
  },
  event: async ({ event }) => {
    if (event?.type === 'session.idle') await capture(directory, 'checkpoint', event.properties?.sessionID);
  },
  'experimental.session.compacting': async ({ sessionID }, output) => {
    await capture(directory, 'precompact', sessionID);
    const context = (await run(['resume'], { cwd: directory })).trim();
    if (context) output.context.push(`Keep these from tagteam in the summary (task, next step, rules):\n\n${context}`);
  },
});
