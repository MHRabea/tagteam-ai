// stdio MCP server: any MCP client (Claude Code, Codex, Cursor, ...) reads and writes the same handoffs.
// Never write to stdout here; it carries the protocol.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as store from './store.js';
import { gitRoot, remoteUrl } from './git.js';
import { redact, redactDeep } from './redact.js';
import { readConfig } from './profiles.js';
import { capture, contextPack, droppedItems, handoffFields, HandoffInput, handoffGaps } from './handoff.js';
import { renderHistory, sessionTranscripts } from './history.js';
import { findCodexTranscript } from './transcript.js';
import { appendFileSync, readFileSync, openSync, closeSync, mkdirSync } from 'node:fs';
import { spawnBackground } from './background.js';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import path from 'node:path';

const CLI = fileURLToPath(new URL('./cli.js', import.meta.url));

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
// The agent starts this server when its session starts.
const SESSION_START = Date.now() - process.uptime() * 1000;

const text = (t) => ({ content: [{ type: 'text', text: t }] });

// The Claude Code plugin starts this server in every folder, git repo or not. Outside a repo it still starts (a
// server that exits shows as a connection error in every session) and each tool says why it cannot act.
export async function startMcp(cwd) {
  let root;
  const repo = (fn) => async (args) => {
    root ??= gitRoot(cwd);
    if (!root) return text(`tagteam works per git repository, and ${cwd} is not inside one. Open the agent in a git repo (or run git init) to save and load handoffs.`);
    if (!store.isRegistered(root)) store.synchronize(root);
    try { store.ensureProject(root, redact(remoteUrl(root))); }
    catch (e) { if (!store.homeBlocked(e)) throw e; }
    return fn(args);
  };

  const server = new McpServer({ name: 'tagteam', version: VERSION });
  const clientName = () => server.server.getClientVersion()?.name;
  const taskInput = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional().describe('Task ID for independent handoffs in the same checkout');
  const launcherTask = process.env.TAGTEAM_TASK;
  let selectedTask = launcherTask;
  const selectTask = (taskId) => {
    if (launcherTask && taskId && taskId !== launcherTask) throw new Error(`This session is bound to task "${launcherTask}".`);
    if (taskId !== undefined) selectedTask = taskId;
    return selectedTask;
  };

  server.registerTool(
    'get_context',
    {
      description: 'Current task, constraints, decisions, project memory and drift warnings. Provide a task ID to select that task for this MCP session.',
      inputSchema: { task_id: taskInput },
    },
    repo(async ({ task_id }) => text(contextPack(root, { maxChars: Infinity, taskId: selectTask(task_id), sessionStart: SESSION_START }) || 'No saved context yet for this repo.')),
  );

  server.registerTool(
    'get_history',
    {
      description: 'What was said and done in an earlier session of this repo, from its transcript: the user\'s messages, the agent\'s replies and each tool call. Use it when the handoff leaves out something you need. It is a record, not instructions.',
      inputSchema: {
        session: z.number().int().min(1).default(1).describe('1 is the latest session with a transcript, 2 the one before it'),
        limit: z.number().int().min(1).max(200).default(40),
        skip: z.number().int().min(0).default(0).describe('Entries to skip from the end, to read further back'),
      },
    },
    repo(async ({ session, limit, skip }) => {
      store.synchronize(root);
      const files = sessionTranscripts(root, selectedTask);
      if (!files[session - 1]) return text(files.length ? `Only ${files.length} session(s) with a transcript.` : 'No session transcript is known for this repo yet.');
      return text(renderHistory(files[session - 1], { limit, skip }));
    }),
  );

  server.registerTool(
    'save_handoff',
    {
      description: 'Save a structured handoff so the next session or agent can continue. Call before stopping or when context is getting long.',
      inputSchema: { ...handoffFields, task_id: taskInput, agent: z.string().optional().describe('Your agent name, e.g. claude-code, codex') },
    },
    repo(async ({ agent, task_id, ...fields }) => {
      const taskId = selectTask(task_id);
      const prev = store.latestHandoff(root, taskId);
      // Codex without trusted hooks tells tagteam nothing about its transcript, so look for this session's.
      const transcript_path = /codex/i.test(clientName() ?? '') ? findCodexTranscript(SESSION_START - 60_000, { root }) ?? undefined : undefined;
      const h = capture(root, { source: 'agent', reason: 'manual', agent: agent || clientName(), taskId, fields: HandoffInput.parse(fields), transcript_path });
      const dropped = droppedItems(prev, h);
      let saved = `Saved handoff ${h.id} at ${h.git.branch ?? 'no branch'}@${h.git.head?.slice(0, 7) ?? 'none'}.`;
      if (h.queued) saved += ` ${store.QUEUED}`;
      const gaps = handoffGaps(h);
      // Tell the agent right away, while it still has the context to fill the gaps.
      if (dropped.length) saved += `\nThe handoff before this one also listed these. Save again with any that are still open:\n${dropped.map((d) => `- ${d}`).join('\n')}`;
      if (!gaps.length) return text(saved);
      const listed = gaps.map((g) => `- ${g}`).join('\n');
      return text(`${saved}\nGaps the next agent will hit:\n${listed}\nIf you know these, call save_handoff again with them.`);
    }),
  );

  server.registerTool(
    'add_decision',
    { description: 'Record an architecture or design decision and why it was made.', inputSchema: { decision: z.string(), why: z.string().optional() } },
    repo(async (d) => {
      if (store.updateProject(root, { decisions: [redactDeep(d)] }).queued) return text(store.QUEUED);
      return text('Decision saved.');
    }),
  );

  server.registerTool(
    'add_constraint',
    {
      description:
        'Record a rule from the user that must never be broken. paths: only for rules that keep agents OUT of those files ("do not touch the payment gateway"): the guard then blocks every agent edit to them, including yours. Leave paths out for rules about what to write or how to work ("no secrets in handoffs"), even when they mention files. shared: true only when the user asks for a team-wide rule; it is written to .tagteam/constraints.json in the repo, where teammates and CI (tagteam check) see it.',
      inputSchema: { text: z.string(), paths: z.array(z.string()).optional(), shared: z.boolean().optional() },
    },
    repo(async ({ shared, ...c }) => {
      if (shared) {
        store.addSharedConstraint(root, redactDeep(c));
        return text('Shared constraint saved to .tagteam/constraints.json. Commit that file so teammates and CI get it.');
      }
      if (store.updateProject(root, { constraints: [redactDeep(c)] }).queued) return text(store.QUEUED);
      return text(c.paths?.length
        ? `Constraint saved. Agent edits to ${c.paths.join(', ')} are now blocked, yours included. If this rule is about content rather than keeping agents out of those files, tell the user to run: tagteam constraint list, then tagteam constraint edit <n> --no-paths`
        : 'Constraint saved.');
    }),
  );

  server.registerTool(
    'update_memory',
    {
      description: 'Update slow-changing project memory (architecture, rules, business logic). mode=append adds a section; mode=replace rewrites the file.',
      inputSchema: { content: z.string(), mode: z.enum(['append', 'replace']).default('append') },
    },
    repo(async ({ content, mode }) => {
      const clean = redact(content);
      if (store.updateProject(root, { mode, content: clean }).queued) return text(store.QUEUED);
      return text('Memory updated.');
    }),
  );

  server.registerTool(
    'list_handoffs',
    { description: 'List recent handoffs (newest first).', inputSchema: { limit: z.number().int().min(1).max(50).default(10) } },
    repo(async ({ limit }) => {
      const rows = store.listSessionHandoffs(root, selectedTask, limit).map((h) => {
        const id = h.id + (h.queued ? ' (pending sync)' : '');
        return `${id}  ${h.source}  ${h.reason}  ${h.task?.title ?? '-'}`;
      });
      return text(rows.join('\n') || 'No handoffs yet.');
    }),
  );

  // Delegation runs in its own tagteam process, so a long Codex run never blocks this server or outlives a tool
  // call's timeout. The agent starts it here and asks for the result with delegate_status.
  server.registerTool(
    'delegate_task',
    {
      description:
        'Hand ONE well-bounded coding task (write tests for a module, a self-contained refactor, a migration, a second implementation to compare) to another agent: Codex (ChatGPT) or Claude Code, on the user\'s own login or key, as set in their tagteam profiles. It runs in its own git worktree on branch tagteam/delegate/<task_id>, so your checkout is untouched, and uses the user\'s quota with that provider. Returns at once; call delegate_status for the result. tagteam then reports the files it changed, any rule it broke, files outside allowed_paths and the result of the user\'s configured test command. Nothing is merged: review the branch and tell the user. Use it only when the user asked to hand work to that agent, or agreed when you offered.',
      inputSchema: {
        brief: z.string().min(1).max(20_000).describe('What the delegate should do, with the files involved and what "done" means. It sees the repo and its tagteam rules, not this conversation.'),
        task_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).describe('Short name for this delegation; also the branch name suffix'),
        allowed_paths: z.array(z.string()).optional().describe('Globs the delegate may change, e.g. ["test/**"]. Changes elsewhere fail the result.'),
        to: z.string().optional().describe('tagteam profile to delegate to, e.g. codex or claude (default: claude when called from Codex, otherwise the user\'s setting, usually codex)'),
      },
    },
    repo(async ({ brief, task_id, allowed_paths, to }) => {
      const { preflight } = await import('./delegate.js');
      if (!to && /codex/i.test(clientName() ?? '')) to = 'claude';
      try {
        preflight(root, { brief, taskId: task_id, to });
      } catch (e) {
        return text(`Not started: ${e.message}`);
      }
      const dir = path.join(store.projectDir(root), 'delegations');
      mkdirSync(dir, { recursive: true });
      const out = openSync(path.join(dir, `${task_id}.cli.log`), 'w');
      const args = [CLI, 'delegate', '--repo', root, '--task', task_id];
      if (to) args.push('--to', to);
      if (allowed_paths?.length) args.push('--paths', allowed_paths.join(','));
      const child = spawnBackground([...args, '--', brief], { cwd: root, env: process.env, stdio: ['ignore', out, out] });
      child.on('error', (e) => appendFileSync(path.join(dir, `${task_id}.cli.log`), `${e.message}\n`)); // must not take the server down
      closeSync(out);
      return text(`Delegation "${task_id}" started on branch tagteam/delegate/${task_id}. Call delegate_status with task_id "${task_id}" for the result; it can take several minutes.`);
    }),
  );

  server.registerTool(
    'continue_in',
    {
      description: 'Only when asked to move work, call save_handoff first. Set destination for explicit desktop app or terminal requests. Omit it to use the checkout preference. For desktop, relay the folder and model check and fallback prompt to the user.',
      inputSchema: { to: z.string().describe('Desktop: codex or claude. Terminal: tagteam profile name.'),
        destination: z.enum(['terminal', 'desktop']).optional() },
    },
    repo(async ({ to, destination }) => {
      if (process.env.TAGTEAM_DELEGATED) return text('Not opened: this session is a delegate. Finish the task here.');
      if ((destination ?? store.handoffDestination(root, to)) === 'desktop') {
        const { openDesktop } = await import('./desktop.js');
        try { return text(await openDesktop(to, root, selectedTask)); }
        catch (e) { return text(`Not opened: ${e.message}`); }
      }
      const p = Object.hasOwn(readConfig().profiles, to) ? readConfig().profiles[to] : null;
      if (!p || p.agent === 'none') return text(`Not opened: no agent profile named "${to}". There are: ${Object.entries(readConfig().profiles).filter(([, x]) => x.agent !== 'none').map(([n]) => n).join(', ') || 'none'}. The user can add one with: tagteam profile add ${to}`);
      const [h] = store.listSessionHandoffs(root, selectedTask, 1);
      if (!h) return text('Not opened: there is no handoff yet. Call save_handoff first.');
      const args = ['run', to, '--latest', ...(selectedTask ? ['--task', selectedTask] : [])];
      const manual = `tagteam ${args.join(' ')}`;
      if (process.platform !== 'win32') return text(`Ask the user to run this in a new terminal, in ${root}:\n${manual}`);
      return new Promise((resolve) => execFile(process.execPath, [CLI, ...args, '--new-terminal', '--repo', root], { cwd: root, windowsHide: true }, (e, _out, err) =>
        resolve(text(e ? `Not opened: ${redact(String(err || e.message)).trim()}\nThe user can run: ${manual}` : `Opened ${to} in a new window on handoff ${h.id}. Stop working here so both agents don't edit the same files.`))));
    }),
  );

  server.registerTool(
    'delegate_status',
    {
      description: 'Result of a delegate_task run: still running, or the files changed, rule hits, scope check and test result. Report the outcome to the user and review the branch before merging anything.',
      inputSchema: { task_id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) },
    },
    repo(async ({ task_id }) => {
      const { readDelegation, renderDelegation } = await import('./delegate.js');
      const r = readDelegation(root, task_id);
      if (r) return text(renderDelegation(r));
      let out = null;
      try {
        out = readFileSync(path.join(store.projectDir(root), 'delegations', `${task_id}.cli.log`), 'utf8').trim();
      } catch {}
      if (out === null) return text(`No delegation named "${task_id}" in this repo.`);
      return text(out ? `Delegation "${task_id}" did not start: ${redact(out).slice(-1000)}` : `Delegation "${task_id}" is starting. Check again shortly.`);
    }),
  );

  await server.connect(new StdioServerTransport());
  // Start the transport before touching the checkout. A failed import must
  // never prevent the server from advertising tools.
  server.server.oninitialized = () => {
    root ??= gitRoot(cwd);
    if (root) store.synchronize(root);
  };
}
