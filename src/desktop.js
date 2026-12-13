import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as store from './store.js';

export function desktopDraft(to, root, handoff) {
  if (!['claude', 'codex'].includes(to)) throw new Error('Choose codex or claude for the desktop app.');
  if (!handoff) throw new Error('No local handoff yet for this task. Save a handoff first.');
  if (!/^[A-Za-z0-9][\w-]*$/.test(handoff.id)) throw new Error('Invalid handoff ID.');
  const task = handoff.task_id ? store.validateTaskId(handoff.task_id) : undefined;
  const prompt = [
    `Continue work in the checkout ${JSON.stringify(root)}. Verify git rev-parse --show-toplevel matches this folder before editing. Stop if it differs.`,
    `Run tagteam restore ${handoff.id}${task ? ' --task ' + task : ''} here. Stop if this exact handoff is unavailable.`,
    task && `Use task_id "${task}" for tagteam MCP calls and --task ${task} for saves.`,
    'Check drift and constraints, then carry out the next authorized action and verify it. If blocked, ask for the specific missing input. Do not just acknowledge the handoff.',
    // Codex Work mode runs the conversation on ChatGPT's servers: no tagteam hook fires and no local transcript is
    // written, so the agent has to save the handoff itself.
    `Save a handoff after each step that changes files and again before you stop, because a usage limit can end this session without warning: use the tagteam MCP tool save_handoff if you have it, otherwise pipe JSON with completed, next_action, tests and pending_checks to tagteam capture --json --agent ${to === 'codex' ? 'codex' : 'claude-code'}${task ? ' --task ' + task : ''}.`,
  ].filter(Boolean).join(' ');
  const folder = encodeURIComponent(root);
  const draft = encodeURIComponent(prompt);
  const url = to === 'codex' ? `codex://threads/new?path=${folder}&prompt=${draft}`
    : `claude://code/new?folder=${folder}&q=${draft}`;
  return { prompt, url };
}

export async function openDesktop(to, root, taskId, dryRun = false) {
  if (process.env.TAGTEAM_DELEGATED) throw new Error('This session is a delegate. Finish the task here.');
  const handoff = taskId ? store.listSessionHandoffs(root, taskId, 1)[0] : store.localHandoff(root);
  const { prompt, url } = desktopDraft(to, root, handoff);
  const instructions = `Check the project folder and model in ${to === 'codex' ? 'Codex' : 'Claude Code'} before sending. If the draft is missing, paste this in the local project:\n${prompt}`;
  if (dryRun) return `Preview only. ${instructions}`;
  try {
    const run = promisify(execFile);
    if (process.platform === 'win32') {
      // Keep the URL out of shell syntax, including the query separator.
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:TAGTEAM_DESKTOP_URL -ErrorAction Stop'],
        { windowsHide: true, env: { ...process.env, TAGTEAM_DESKTOP_URL: url } });
    } else {
      await run(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
    }
  } catch {
    throw new Error(`Could not open the ${to} app. Open it manually. ${instructions}`);
  }
  return `Requested a desktop draft for handoff ${handoff.id}. ${instructions}`;
}
