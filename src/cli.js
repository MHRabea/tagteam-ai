#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { gitRoot, remoteUrl } from './git.js';
import { redact } from './redact.js';
import { capture, contextPack, handoffReceipt, handoffTime, statusReport, renderHandoff, HandoffInput, checkRange, prReport, statusJson } from './handoff.js';
import { laterCheck } from './compaction.js';
import { attachedMessages, readTranscript, recentUserMessages, transcriptBelongs } from './transcript.js';
import { INSTALLERS, repoHasTagteamHooks } from './install.js';
import { setup } from './setup.js';
import { normaliseHook, sessionContext, denyTool } from './hooks.js';
import { PRESETS, readConfig, buildProfile, saveProfile, removeProfile, setChain, promptHidden, needsKey, isLogin } from './profiles.js';

const HELP = `tagteam — git-verified session handoffs for AI coding agents

Usage:
  Use --repo <folder> to select a checkout and --task <id> to select a named handoff.
  tt session list [--limit N] [--all] [--details]
                                        List the last four checkpoints or search all checkouts
  tt session show <handoff-id>         Read a saved handoff
  tt session select <number|task|id> [profile]
                                        Preview a checkpoint or continue it with a profile
  tt checkpoint save                   Save local progress
  tt checkpoint resume <id> [profile]  Preview a checkpoint or launch a profile from it in a new task
  tagteam save [--session <id> --transcript <path> --task <id>]
                                        Save a local checkpoint without calling an agent
  tagteam sessions [--all]              List saved checkpoints in this checkout or all registered checkouts
  tt dashboard [--port n] [--no-open] [--json]
                                        A local, read-only page: every repo, what its agents are doing, what needs you
  tagteam restore [handoff-id]          Print the selected or newest checkpoint with current drift warnings
  tagteam attach <transcript> --session <id> --task <id>
                                        Save recent messages from an explicitly selected local session
  tagteam                               Start the first profile of your chain here (same as tagteam run)
  tagteam run [profile] [--fresh] [--latest] [--new-terminal] [--no-summary] [--auto-switch] [--add-dir <folder>]
                                        Start an agent with the saved context; on exit save a handoff and offer the next
                                        profile. --fresh: same context, but the agent waits for your
                                        prompt instead of continuing. --auto-switch: if it stopped on a usage limit, start the next one without asking
  tt guide                             Step by step: two accounts, new session, mid-task, usage limit
  tt auth [claude|chatgpt|<name> ...] [--config-dir d]
                                        Sign in to your accounts once; offers to add a second one. A new name
                                        (claude2, codex2) adds that account
  tt auth <name> --again               Sign in to that account again, as someone else
  tt auth plans                        Your accounts: plan and whether each is signed in
  tt switch <name> [--new-terminal]    Save where you are and continue on another account or agent
  tagteam profile add <name> [--key] [--preset p] [--agent claude|codex|custom] [--base-url u] [--model m] [--command c]
  tagteam profile add <name> --account [--config-dir d]
                                        Second Claude Code or ChatGPT login (name it claude2, codex2, ...)
  tagteam profile login <name> | status Sign in to it with the agent's own login; show which are signed in
  tagteam profile list | rm <name>      Presets: ${Object.keys(PRESETS).join(', ')}
  tagteam chain a,b,c                   Profile order used when switching

  tagteam setup [--agent a,b] [--dry-run]
                                        Register this repo and wire tagteam into every agent found on this machine
                                        (or the ones named). Safe to re-run
  tagteam init                         Register the current git repo
  tagteam install <agent>               Wire tagteam into an agent for this repo:
                                        claude, codex, cursor, gemini, antigravity, opencode, cline, aider
  tagteam capture [--json] [--agent n]  Save a handoff (--json: read handoff fields from stdin)
  tagteam resume                        Print the context pack (task, constraints, drift)
  tt app <codex|claude> [--task <id>] [--dry-run]  Prepare a local desktop continuation
  tt split <name> "<task>" [--test cmd] [--setup cmd] [--dry-run] [--yes]
                                        Split one task between Claude Code and Codex, in parallel, each on its own branch
  tt split status|merge <name>         See the pieces, or merge the ones that passed
  tt auto-switch [on|off]              Start the other AI by itself when one stops on a usage limit
  tt destination [codex|claude] [desktop|terminal|auto]  Show or set where "hand this to" opens (auto by default)
  tagteam status [--json]               Drift, guardrail and completeness report (exit 2 on drift or guardrail hits)
  tagteam check [--base <ref>]          CI/pre-push: files changed since <ref> (default origin/HEAD) vs constraints (exit 2 on hits)
  tagteam share [on|off]                Team mode: write the latest handoff to .tagteam/handoff.json (commit it).
                                        on: automatically share unnamed agent handoffs
  tagteam report [--base <ref>]         Markdown summary for a PR: shared handoff, changes since it, constraint hits
  tagteam log                           List handoffs
  tagteam show [id]                     Show a handoff (default: latest)
  tagteam constraint "<text>" [--paths "a/**,b"] [--shared] [--warn-only]
                                        --shared: save in .tagteam/constraints.json (commit it). --warn-only: never block edits
  tagteam constraint list [--json]      Numbered rules: shared and local, and which files each one blocks
  tagteam constraint edit <n> [--text "..."] [--paths "a/**"] [--no-paths] [--warn-only | --block]
  tagteam constraint remove <n>         Delete rule n (numbers from constraint list)
  tagteam decision "<text>" [--why "..."]
  tagteam decision list [--json] | remove <n>
  tagteam guard [on|off]                Block agent edits to protected paths (Claude Code hook; default on)
  tagteam history [n] [--limit N]       Show what was said and done in the latest session (or the nth newest)
  tagteam history on|off                off: never save or hand over conversations in this repo
  tagteam verify [--yes] [--timeout s]  Re-run the handoff's test command and compare with what it claims (exit 2 on a false pass)
  tagteam delegate --task <id> "<brief>" [--to profile] [--paths "a/**,b"] [--setup "npm ci"] [--test "npm test"] [--minutes n]
                                        Hand one task to Codex (default) or Claude Code (--to claude) in its own worktree and branch,
                                        then report files changed, rule hits, scope and your tests (exit 2 on problems)
  tagteam delegate status <id>          Show the result of a delegation
  tagteam mcp                           Start the MCP server (stdio)
  tagteam sync [--status|--dry-run] [--json]  Sync pending checkpoints or inspect storage
  tagteam doctor                        Check node, git, agents, keys and the repo (exit 1 on problems)
  tagteam --version                     Print the installed version

Hook mode (used by installed hooks; reads hook JSON on stdin, never fails the agent):
  tagteam resume --hook
  tagteam capture --auto --reason checkpoint|precompact|session_end`;

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: 'boolean', short: 'v' },
      auto: { type: 'boolean' },
      hook: { type: 'boolean' },
      json: { type: 'boolean' },
      reason: { type: 'string' },
      agent: { type: 'string' },
      paths: { type: 'string' },
      why: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      key: { type: 'boolean' },
      'key-stdin': { type: 'boolean' },
      preset: { type: 'string' },
      'base-url': { type: 'string' },
      model: { type: 'string' },
      command: { type: 'string' },
      account: { type: 'boolean' },
      'config-dir': { type: 'string' },
      again: { type: 'boolean' },
      'summary-model': { type: 'string' },
      'no-summary': { type: 'boolean' },
      'auto-switch': { type: 'boolean' },
      'add-dir': { type: 'string', multiple: true },
      shared: { type: 'boolean' },
      'warn-only': { type: 'boolean' },
      'no-paths': { type: 'boolean' },
      block: { type: 'boolean' },
      text: { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      timeout: { type: 'string' },
      base: { type: 'string' },
      status: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      plugin: { type: 'boolean' },
      repo: { type: 'string' },
      task: { type: 'string' },
      session: { type: 'string' },
      transcript: { type: 'string' },
      all: { type: 'boolean' },
      limit: { type: 'string' },
      details: { type: 'boolean' },
      latest: { type: 'boolean' },
      fresh: { type: 'boolean' },
      'new-terminal': { type: 'boolean' },
      to: { type: 'string' },
      test: { type: 'string' },
      setup: { type: 'string' },
      minutes: { type: 'string' },
      plan: { type: 'string' },
      port: { type: 'string' },
      'no-open': { type: 'boolean' },
    },
  });
} catch (e) {
  // A bad flag gets one readable line, not a Node stack trace. Hooks must never break the agent session.
  const hook = process.argv.includes('--hook') || process.argv.includes('--auto');
  // Except the guard, which fails closed (see guardHook): exit 2 blocks the action in Claude Code and Gemini CLI.
  if (hook && process.argv.includes('guard') && process.env.TAGTEAM_GUARD !== 'off') {
    const reason = `tagteam guard could not check this action (${e.message.split('. ')[0]}), so it was blocked to be safe. Ask the user to run "tagteam doctor".`;
    if (process.argv.includes('antigravity')) process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
    else console.error(reason);
    process.exit(process.argv.includes('antigravity') ? 0 : 2);
  }
  console.error(`tagteam: ${e.message.split('. ')[0]}.\nRun "tagteam --help" for usage.`);
  process.exit(hook ? 0 : 1);
}
const { values: opt, positionals } = parsed;
const inheritedTask = process.env.TAGTEAM_TASK;
const [command, subcommand, ...rest] = positionals;
const aliases = {
  session: { list: 'sessions', show: 'show', select: 'restore' },
  checkpoint: { list: 'sessions', show: 'show', save: 'save', resume: 'restore' },
  list: { handoffs: 'sessions' },
  show: { session: 'show' },
  select: { session: 'restore' },
  view: { handoffs: 'sessions' },
};
const alias = Object.hasOwn(aliases, command) && Object.hasOwn(aliases[command], subcommand)
  ? aliases[command][subcommand]
  : undefined;
const cmd = alias ?? (command === 'session' && !subcommand ? 'sessions' : command === 'resume' && opt['new-terminal'] ? 'run' : command);
const args = alias ? rest : positionals.slice(1);
const hookMode = Boolean(opt.auto || opt.hook);

async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid ${what} JSON on stdin: ${e.message}`);
  }
}

function requireRoot(cwd = opt.repo ?? process.cwd()) {
  const root = gitRoot(cwd);
  if (!root) throw new Error(`Not inside a git repository: ${cwd}`);
  return root;
}

// --plugin: the hook comes from the Claude Code plugin. It does nothing when tagteam's own hooks already run here
// (from `tagteam install claude` in the repo, or a session started by `tagteam run`, which sets TAGTEAM_ROOT).
const pluginDefers = (root) => Boolean(opt.plugin && (process.env.TAGTEAM_ROOT || repoHasTagteamHooks(root)));

// One line on what a rule does, for constraint list/edit.
function describeRule(c) {
  const where = c.shared ? 'shared (repo)' : 'local';
  if (!c.paths?.length) return `${where} · reminder only, blocks nothing`;
  return `${where} · ${c.enforce === 'warn' ? 'warns on' : 'BLOCKS agent edits to'}: ${c.paths.join(', ')}`;
}

const register = (root) => {
  try {
    return store.ensureProject(root, redact(remoteUrl(root)));
  } catch (e) {
    if (!store.homeBlocked(e)) throw e; // a sandbox: capture queues the handoff in the repo instead
  }
};

function sessionLimit() {
  if (opt.limit === undefined) return opt.all ? Infinity : 4;
  const limit = Number(opt.limit);
  if (!/^\d+$/.test(opt.limit) || !Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer.');
  return limit;
}

function selectHandoff(root, selection, taskId = process.env.TAGTEAM_TASK) {
  if (!selection || selection === 'latest') return store.listSessionHandoffs(root, taskId, 1)[0];
  if (/^\d+$/.test(selection)) {
    const position = Number(selection);
    if (!Number.isSafeInteger(position) || position < 1) throw new Error('Choose a positive number from tagteam session list.');
    return store.listSessionHandoffs(root, taskId, position)[position - 1];
  }
  const exact = store.readHandoff(root, selection);
  // An explicit checkpoint keeps its original task even when --task names
  // a destination. A launcher-bound session must stay on its own task.
  if (exact && inheritedTask && exact.task_id !== inheritedTask) throw new Error('Handoff belongs to a different task.');
  return exact ?? store.listSessionHandoffs(root, taskId ?? selection)
    .find((handoff) => handoff.task_id === selection);
}

async function runInNewTerminal(root, args) {
  if (process.platform !== 'win32') throw new Error('--new-terminal supports Windows PowerShell. Open a second terminal to run tagteam on this platform.');
  // PowerShell also ends a quoted string on curly single quotes, which a folder name may contain.
  const quote = (s) => "'" + s.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&') + "'";
  const script = `Set-Location -LiteralPath ${quote(root)}; & ${[process.execPath, fileURLToPath(import.meta.url), ...args].map(quote).join(' ')}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const start = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoLogo','-NoExit','-EncodedCommand','${encoded}' -WorkingDirectory ${quote(root)} -WindowStyle Normal`;
  await new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(start, 'utf16le').toString('base64')],
      { cwd: root, windowsHide: true }, (error) => error ? reject(error) : resolve());
  });
}

async function main() {
  if (opt.task !== undefined) process.env.TAGTEAM_TASK = store.validateTaskId(opt.task);
  if (opt.version || cmd === 'version') return console.log(VERSION);
  if (opt.help || cmd === 'help') return console.log(HELP);
  if (!cmd && !Object.keys(readConfig().profiles).length) {
    return console.log(`${HELP}\n\nFirst run? Add a profile: tagteam profile add claude`);
  }

  switch (cmd ?? 'run') {
    case 'destination': {
      const root = requireRoot();
      const [to, value] = args;
      if (args.length > 2 || (args.length && !['codex', 'claude'].includes(to)) ||
          (args.length === 2 && !['desktop', 'terminal', 'auto'].includes(value))) {
        throw new Error('Usage: tt destination [codex|claude] [desktop|terminal|auto]');
      }
      if (value) store.withLock(root, () => store.writeSettings(root, { [to + 'Destination']: value === 'auto' ? undefined : value }));
      for (const name of to ? [to] : ['codex', 'claude']) {
        const set = store.readSettings(root)[name + 'Destination'];
        console.log(`${name}: ${set ?? `auto (desktop app from a desktop session, else terminal; now ${store.handoffDestination(root, name)})`}`);
      }
      return;
    }
    case 'app': {
      if (args.length !== 1) throw new Error('Usage: tt app <codex|claude> [--task <id>] [--dry-run]');
      const { openDesktop } = await import('./desktop.js');
      return console.log(await openDesktop(args[0], requireRoot(), process.env.TAGTEAM_TASK, opt['dry-run']));
    }
    case 'auto-switch': {
      const { readConfig: read, writeConfig } = await import('./profiles.js');
      if (args[0] && !['on', 'off'].includes(args[0])) throw new Error('Usage: tt auto-switch [on|off]');
      if (args[0]) writeConfig({ ...read(), autoSwitch: args[0] === 'on' });
      return console.log(read().autoSwitch
        ? 'Auto-switch on: when Claude Code or Codex stops on a usage limit, tagteam starts the other one. Never a second login of the same one.'
        : 'Auto-switch off: tagteam asks what to continue with.');
    }

    case 'auth': {
      const { auth } = await import('./accounts.js');
      if ((await auth(args, { configDir: opt['config-dir'], again: opt.again })).length) process.exitCode = 1;
      return;
    }

    case 'guide':
      return console.log(readFileSync(new URL('../docs/quick-start.md', import.meta.url), 'utf8'));

    case 'switch':
    case 'run': {
      const root = requireRoot();
      register(root);
      if (cmd === 'switch') {
        const { saveBeforeSwitch, switchTarget } = await import('./accounts.js');
        args[0] = await switchTarget(args[0]);
        const [latest] = store.listSessionHandoffs(root, process.env.TAGTEAM_TASK, 1);
        if (latest?.task_id) process.env.TAGTEAM_TASK = latest.task_id;
        console.log(`Continuing from checkpoint ${saveBeforeSwitch(root).id}.`);
      } else if (opt.latest || command === 'resume') {
        const [handoff] = store.listSessionHandoffs(root, process.env.TAGTEAM_TASK, 1);
        if (!handoff) throw new Error('No saved checkpoint in the selected scope. Run tagteam session list to see saved work.');
        if (handoff.task_id) process.env.TAGTEAM_TASK = handoff.task_id;
        console.log(`Continuing latest checkpoint ${handoff.id}.`);
      }
      if (opt['new-terminal']) {
        const forwarded = ['run', ...args, '--repo', root];
        if (opt.fresh) forwarded.push('--fresh');
        if (opt['no-summary']) forwarded.push('--no-summary');
        if (opt['auto-switch']) forwarded.push('--auto-switch');
        for (const dir of opt['add-dir'] ?? []) forwarded.push('--add-dir', dir);
        await runInNewTerminal(root, forwarded);
        return console.log('Opened a new PowerShell window for tagteam.');
      }
      const { run } = await import('./launcher.js');
      return run(root, { profile: args[0], summary: !opt['no-summary'], autoSwitch: Boolean(opt['auto-switch'] || readConfig().autoSwitch), addDirs: opt['add-dir'], fresh: opt.fresh });
    }

    case 'profile': {
      const [sub, name] = args;
      if (sub === 'list') {
        const cfg = readConfig();
        if (!Object.keys(cfg.profiles).length) return console.log('No profiles. Try: tagteam profile add claude');
        for (const [n, p] of Object.entries(cfg.profiles)) {
          const where = p.provider?.base_url || p.env?.ANTHROPIC_BASE_URL || p.command || (p.agent === 'none' ? `${p.api?.baseUrl} (summarizer only)` : p.configDir ? `second login in ${p.configDir}` : needsKey(p) ? `${p.api?.baseUrl ?? 'provider default'} (API key)` : 'native login');
          const key = needsKey(p) ? (p.key ? 'key stored' : 'NO KEY') : 'no key needed';
          console.log(`${n.padEnd(14)} ${p.agent.padEnd(7)} ${(p.model ?? '-').padEnd(18)} ${where}  [${key}]`);
        }
        return console.log(`Chain: ${cfg.chain.join(' → ')}`);
      }
      if (sub === 'rm') {
        removeProfile(name);
        return console.log(`Removed ${name}.`);
      }
      if (sub === 'login' || sub === 'status') {
        const { profiles } = readConfig();
        const names = name ? [name] : sub === 'status' ? Object.keys(profiles) : [];
        if (!names.length) throw new Error('Usage: tagteam profile login <name>');
        const { nativeLogin } = await import('./launcher.js');
        for (const n of names) {
          const p = profiles[n];
          if (!p) throw new Error(`No profile named "${n}". See: tagteam profile list`);
          if (!isLogin(p)) {
            if (name) throw new Error(`"${n}" does not use a Claude Code or Codex login.`);
            continue;
          }
          if (sub === 'login') process.exitCode = await nativeLogin(p);
          else console.log(`${n.padEnd(14)} ${(await nativeLogin(p, { status: true })) === 0 ? 'signed in' : `signed out (run: tagteam profile login ${n})`}`);
        }
        return;
      }
      if (sub !== 'add' || !name) throw new Error('Usage: tagteam profile add <name> | login <name> | status | list | rm <name>');
      const p = buildProfile(name, {
        preset: opt.preset,
        agent: opt.agent,
        model: opt.model,
        baseUrl: opt['base-url'],
        command: opt.command,
        summaryModel: opt['summary-model'],
        account: opt.account,
        configDir: opt['config-dir'],
      });
      const keyed = needsKey(p);
      const had = Boolean(readConfig().profiles[name]?.key);
      let key = null;
      if (keyed && (opt.key || opt['key-stdin'] || !had)) {
        key = opt['key-stdin'] ? (await readStdin()).trim() : await promptHidden(`API key for ${name} (hidden): `);
        if (!key) throw new Error('Empty key.');
      }
      saveProfile(name, p, key);
      return console.log(`Saved "${name}" (${p.agent}, ${keyed ? 'key encrypted' : 'no key needed'}). Chain: ${readConfig().chain.join(' → ')}${p.configDir ? `\nSign in to this account: tagteam profile login ${name}\nThen use it with: tagteam run ${name} --latest` : ''}`);
    }

    case 'chain': {
      if (!args[0]) return console.log(readConfig().chain.join(' → ') || '(empty)');
      setChain(args[0].split(',').map((s) => s.trim()).filter(Boolean));
      return console.log(`Chain: ${readConfig().chain.join(' → ')}`);
    }

    case 'init': {
      const root = requireRoot();
      register(root);
      return console.log(`Registered ${root}\nData: ${store.projectDir(root)}`);
    }

    case 'setup': {
      const root = requireRoot();
      if (!opt['dry-run']) register(root);
      const agents = opt.agent ? opt.agent.split(/[,\s]+/).filter(Boolean) : null;
      const { lines, installed } = setup(root, { agents, dryRun: opt['dry-run'] });
      console.log([`Repo: ${root}`, ...lines].join('\n'));
      if (installed.length) console.log('\nRestart your agents in this repo. Check everything with: tagteam doctor');
      if (!opt['dry-run']) await (await import('./accounts.js')).askAutoSwitch();
      return;
    }

    case 'install': {
      const root = requireRoot();
      register(root);
      const target = args[0];
      const fn = INSTALLERS[target];
      if (!fn) throw new Error(`Usage: tagteam install ${Object.keys(INSTALLERS).join('|')}`);
      return console.log(fn(root).join('\n'));
    }

    case 'save':
    case 'attach': {
      const transcript = cmd === 'attach' ? args[0] : opt.transcript;
      const importing = cmd === 'attach' || transcript !== undefined || opt.session !== undefined;
      const taskId = process.env.TAGTEAM_TASK;
      if (importing && (!transcript || !opt.session || !taskId)) {
        throw new Error('To import a session, use tagteam save --transcript <path> --session <id> --task <id>.');
      }
      const root = requireRoot();
      const previous = store.latestHandoff(root, taskId);
      const messages = importing ? attachedMessages(transcript, opt.session, root) : previous?.recent_user_messages;
      register(root);
      const h = capture(root, { reason: cmd, taskId, session_id: opt.session ?? previous?.session_id, recent_user_messages: messages });
      if (importing) store.bindSession(root, opt.session, taskId);
      const detail = importing ? ` with ${messages.length} recent user messages` : ' from local Git state and existing handoff context';
      return console.log(`Saved handoff ${h.id}${taskId ? ` for "${taskId}"` : ''}${detail}.${h.queued ? ' ' + store.QUEUED : ''}`);
    }

    case 'capture': {
      let hook = {};
      let fields;
      if (opt.auto) hook = normaliseHook(parseJson((await readStdin()) || '{}', 'hook'));
      if (opt.json) fields = HandoffInput.parse(parseJson(await readStdin(), 'handoff'));
      const root = opt.auto ? gitRoot(hook.cwd || process.cwd()) : requireRoot();
      if (!root) return; // hook fired outside a git repo: nothing to save
      if (pluginDefers(root)) return;
      register(root);
      const attachedTask = store.sessionTask(root, hook.session_id);
      // A session that started in another folder: save git state only, none of its conversation.
      if (hook.transcript_path && !attachedTask && !transcriptBelongs(hook.transcript_path, root)) {
        delete hook.transcript_path;
        delete hook.prompt;
      }
      const history = hook.transcript_path && (!opt.agent || opt.agent === 'codex') ? readTranscript(hook.transcript_path) : [];
      const messages = recentUserMessages(hook.transcript_path, 5, 500, history);
      const assistant = history.findLast((message) => message.role === 'assistant')?.text.slice(0, 1200);
      const submittedPrompt = opt.reason === 'prompt' && typeof hook.prompt === 'string' ? hook.prompt.trim().slice(0, 500) : undefined;
      const h = capture(root, {
        source: fields ? 'agent' : 'auto',
        reason: opt.reason || 'manual',
        agent: opt.agent || (opt.auto ? 'claude-code' : undefined),
        session_id: hook.session_id,
        fields,
        taskId: process.env.TAGTEAM_TASK ?? attachedTask,
        recent_user_messages: messages.length ? messages.slice(-5) : undefined,
        recent_assistant_message: assistant,
        submittedPrompt,
        transcript_path: hook.transcript_path,
      });
      if (!opt.auto) console.log(h.queued ? `Saved handoff ${h.id}. ${store.QUEUED}` : `Saved handoff ${h.id}`);
      // A session in a desktop app that stopped on a usage limit: with auto-switch on, open the other AI's desktop app
      // on this handoff, once per session. Never another login of the same AI.
      if (opt.auto && !h.queued && ['checkpoint', 'session_end'].includes(opt.reason) && hook.transcript_path && hook.session_id &&
          !process.env.TAGTEAM_DELEGATED) {
        const { hostApp, limitSwitchTo } = await import('./host.js');
        const host = hostApp();
        if (host && readConfig().autoSwitch) {
          const { detectLimit } = await import('./transcript.js');
          const to = limitSwitchTo(host, readConfig(), Boolean(detectLimit(hook.transcript_path)));
          if (to && store.firstForSession(root, 'limit-switch', hook.session_id)) {
            try {
              const { openDesktop } = await import('./desktop.js');
              await openDesktop(to, root, process.env.TAGTEAM_TASK ?? attachedTask);
            } catch {}
          }
        }
      }
      // The first prompt after compaction: the summary is in the transcript now, so say what it left out.
      const pending = opt.reason === 'prompt' && !h.queued && store.takeCompaction(root, hook.session_id);
      if (pending) {
        const note = laterCheck({ file: pending, handoff: h, constraints: store.allConstraints(root) });
        if (note === null) store.markCompaction(root, hook.session_id, pending); // still not written: try the next prompt
        else if (note) process.stdout.write(note);
      }
      return;
    }

    case 'resume': {
      const hook = opt.hook ? normaliseHook(parseJson((await readStdin()) || '{}', 'hook')) : {};
      const root = opt.hook ? gitRoot(hook.cwd || process.cwd()) : requireRoot();
      if (root && pluginDefers(root)) return;
      if (root) store.synchronize(root);
      if (!root || (!store.isRegistered(root) && !store.listHandoffs(root).length)) {
        if (!opt.hook) console.log('Project not registered. Run `tagteam init`.');
        return;
      }
      // Claude Code and Codex start the session again after compacting it, with source "compact".
      // Claude Code writes the compaction summary to the transcript only after this hook, so it is checked on the
      // next prompt; Codex encrypts its summary, so there is nothing to check later.
      const compacted = hook.source === 'compact' ? { transcript: hook.transcript_path, later: !opt.agent && Boolean(hook.session_id) } : undefined;
      let pack = contextPack(root, { taskId: process.env.TAGTEAM_TASK ?? store.sessionTask(root, hook.session_id), compacted });
      // Started with `tagteam run --fresh`. After a compaction the session has its own work to go on with.
      if (pack && process.env.TAGTEAM_FRESH && !['compact', 'resume'].includes(hook.source)) {
        const { FRESH_NOTE } = await import('./launcher.js');
        pack = `${FRESH_NOTE}\n\n${pack}`;
      }
      // At the start of a session, say what would make a handoff fail later (signed-out account, untrusted Codex hooks).
      if (opt.hook && hook.source !== 'compact' && !process.env.TAGTEAM_DELEGATED) {
        try {
          const { setupNotes, accountStatus } = await import('./readiness.js');
          const status = accountStatus();
          const { profiles } = readConfig();
          if (status.stale && process.env.TAGTEAM_ACCOUNT_CHECK !== 'off' && Object.values(profiles).some(isLogin)) {
            const { spawnBackground } = await import('./background.js');
            spawnBackground([fileURLToPath(import.meta.url), 'auth', 'check'], { stdio: 'ignore' });
          }
          const notes = setupNotes(root, { status });
          if (notes) pack = pack ? `${pack}\n${notes}` : notes;
        } catch {}
      }
      if (compacted?.checkLater) store.markCompaction(root, hook.session_id, compacted.file);
      // Gemini CLI and Antigravity read hook output as JSON only; plain text would be ignored.
      const wrapped = opt.hook && pack ? sessionContext(opt.agent, pack) : null;
      if (wrapped) return process.stdout.write(JSON.stringify(wrapped));
      if (pack) process.stdout.write(pack);
      else if (!opt.hook) console.log('No saved context yet.');
      return;
    }

    case 'history': {
      const root = requireRoot();
      store.synchronize(root);
      if (['on', 'off'].includes(args[0])) {
        register(root);
        store.writeSettings(root, { history: args[0] === 'on' });
        return console.log(args[0] === 'on' ? 'On: the next agent sees what was said in the last session.' : 'Off: conversations in this repo are not saved or handed to the next agent. Handoffs still are.');
      }
      if (!store.historyOn(root)) throw new Error('History is off in this repo. Turn it on with: tt history on');
      const { renderHistory, sessionTranscripts } = await import('./history.js');
      const files = sessionTranscripts(root, process.env.TAGTEAM_TASK);
      const n = Number(args[0] ?? 1);
      if (!files[n - 1]) throw new Error(files.length ? `Only ${files.length} session(s) with a transcript.` : 'No session transcript is known for this repo yet.');
      return console.log(renderHistory(files[n - 1], { limit: opt.limit === undefined ? 40 : sessionLimit() }));
    }

    case 'status': {
      const root = requireRoot();
      if (opt.json) return console.log(JSON.stringify(statusJson(root)));
      const { text, ok } = statusReport(root);
      console.log(text);
      if (!ok) process.exitCode = 2;
      return;
    }

    case 'check': {
      const root = requireRoot();
      const base = opt.base || 'origin/HEAD';
      const { files, constraints, violations } = checkRange(root, base);
      const guarded = constraints.filter((c) => c.paths?.length).length;
      console.log(`tagteam check: ${files.length} changed file(s) since ${base}, ${guarded} path rule(s).`);
      if (!guarded) console.log('No path constraints found. Add shared ones with: tagteam constraint "<rule>" --paths "src/x/**" --shared');
      for (const v of violations) {
        console.log(`✗ "${v.constraint}"\n    touched: ${v.files.join(', ')}`);
        // GitHub Actions turns these into annotations on the PR's changed files.
        if (process.env.GITHUB_ACTIONS) for (const f of v.files) console.log(`::error file=${f},title=tagteam constraint::${v.constraint.replace(/[\r\n]+/g, ' ')}`);
      }
      if (violations.length) process.exitCode = 2;
      else console.log('✓ No protected path was touched.');
      return;
    }

    case 'guard': {
      if (opt.hook) {
        // The one hook that fails closed: if the guard itself breaks, the action it was asked about is blocked, not
        // let through unchecked. Every other hook fails open so a tagteam bug never stops the session.
        if (process.env.TAGTEAM_GUARD === 'off') return;
        try { return await guardHook(); }
        catch (e) { return denyTool(opt.agent, guardFailedMessage(e)); }
      }
      const g = await import('./guard.js');
      const root = requireRoot();
      if (args[0] === 'off' && !(process.stdin.isTTY && process.stdout.isTTY)) {
        // Agents run commands without a terminal. Refusing here keeps an agent from switching off its own guard.
        throw new Error('"tagteam guard off" only works in your own terminal, so an agent cannot switch off its own guard. In CI, set TAGTEAM_GUARD=off.');
      }
      if (args[0] === 'on' || args[0] === 'off') {
        register(root);
        g.setGuard(root, args[0] === 'on');
      } else if (args[0]) throw new Error('Usage: tagteam guard [on|off]');
      const rules = store.allConstraints(root).filter((c) => c.paths?.length);
      const blocking = rules.filter((c) => c.enforce !== 'warn');
      console.log(`Guard: ${g.guardEnabled(root) ? 'on' : 'off'}${process.env.TAGTEAM_GUARD === 'off' ? ' (TAGTEAM_GUARD=off)' : ''}. ${blocking.length} blocking path rule(s), ${rules.length - blocking.length} warn-only.`);
      for (const c of rules) console.log(`  ${c.enforce === 'warn' ? 'warn ' : 'block'}  ${c.paths.join(', ')}  — ${c.text}${c.shared ? ' (shared)' : ''}`);
      return;
    }

    case 'verify': {
      const root = requireRoot();
      const { runTests, recordVerification } = await import('./verify.js');
      const h = store.latestHandoff(root);
      const command = h?.tests?.command;
      if (!command) throw new Error('The latest handoff names no test command to re-run.');
      console.log(`Handoff ${h.id} claims tests: ${h.tests.result}\nCommand from the handoff: ${command}`);
      if (!opt.yes) {
        if (!process.stdin.isTTY) throw new Error('Pass --yes to run it without a prompt (only for a command you trust).');
        const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
        const a = (await rl.question('Run this command in the repo? [y/N] ')).trim();
        rl.close();
        if (!/^y(es)?$/i.test(a)) return console.log('Not run.');
      }
      const secs = Number(opt.timeout ?? 600);
      if (!(secs > 0)) throw new Error('--timeout must be a number of seconds');
      const { recordTestRun } = await import('./testrun.js');
      recordTestRun(root, command);
      const v = recordVerification(root, h, command, runTests(root, command, { timeoutMs: secs * 1000 }));
      const mark = v.ok === null ? '?' : v.ok ? '✓' : '✗';
      console.log(`\n${mark} tagteam verify: ${v.verdict}${v.note ? ` (${v.note})` : ''}. The next agent will see this result.`);
      // 2: the claim is false. 1: nothing could be checked (not a test failure).
      if (v.ok === false) process.exitCode = 2;
      else if (v.ok === null) process.exitCode = 1;
      return;
    }

    case 'delegate': {
      const root = requireRoot();
      register(root);
      const { delegate, readDelegation, renderDelegation } = await import('./delegate.js');
      if (args[0] === 'status') {
        const r = readDelegation(root, store.validateTaskId(args[1] ?? opt.task ?? ''));
        if (!r) throw new Error(`No delegation named "${args[1] ?? opt.task}" in this repo.`);
        return console.log(renderDelegation(r));
      }
      const minutes = opt.minutes === undefined ? undefined : Number(opt.minutes);
      if (minutes !== undefined && !(minutes > 0)) throw new Error('--minutes must be a positive number.');
      const r = await delegate(root, {
        brief: args.join(' '),
        taskId: opt.task,
        to: opt.to,
        allowedPaths: opt.paths ? opt.paths.split(',').map((x) => x.trim()).filter(Boolean) : [],
        test: opt.test,
        setup: opt.setup,
        timeoutMin: minutes,
      });
      console.log(`\n${renderDelegation(r)}`);
      if (!r.ok) process.exitCode = 2;
      return;
    }

    case 'split': {
      const root = requireRoot();
      register(root);
      const sp = await import('./split.js');
      if (args[0] === 'status' || args[0] === 'merge') {
        if (args.length !== 2) throw new Error(`Usage: tt split ${args[0]} <name>`);
        if (args[0] === 'status') return console.log(sp.splitStatus(root, args[1]));
        const { skipped, tests } = sp.mergeSplit(root, args[1]);
        if (skipped.length || tests === 'fail') process.exitCode = 2;
        return;
      }
      const [name, ...words] = args;
      const task = words.join(' ').trim();
      if (!name || (!task && !opt.plan)) throw new Error('Usage: tt split <name> "<task>" [--plan plan.json] [--test "npm test"] [--setup "npm ci"] [--minutes n] [--dry-run] [--yes]');
      store.validateTaskId(name);
      const agents = sp.splitAgents();
      let planner = null;
      let plan;
      if (opt.plan) plan = sp.planFromFile(opt.plan);
      else {
        planner = opt.to ?? agents[0];
        console.log(`… tagteam: asking ${planner} to split the task (read-only)`);
        ({ plan } = await sp.askPlanner(root, task, { planner }));
      }
      const pieces = sp.assign(sp.checkPlan(plan), agents);
      console.log(`\nPlan:\n${sp.renderPlan(pieces)}\n`);
      if (opt['dry-run']) return console.log(`Dry run: nothing started. Save the plan, edit it, then run: tt split ${name} --plan <file>`);
      if (!opt.yes) {
        if (!process.stdin.isTTY) throw new Error('Add --yes to start the pieces (no terminal to ask in).');
        const { confirm } = await import('./accounts.js');
        if (!(await confirm('Start these pieces now, each on its own branch?'))) return console.log('Not started.');
      }
      const minutes = opt.minutes === undefined ? undefined : Number(opt.minutes);
      if (minutes !== undefined && !(minutes > 0)) throw new Error('--minutes must be a positive number.');
      const { results } = await sp.runSplit(root, name, task || plan.task || name, pieces, { test: opt.test, setup: opt.setup, timeoutMin: minutes, planner });
      console.log(`\n${sp.splitStatus(root, name)}`);
      const ok = results.filter((r) => r.ok).length;
      console.log(`\n${ok} of ${results.length} pieces passed. Review them, then: tt split merge ${name}`);
      if (ok < results.length) process.exitCode = 2;
      return;
    }

    case 'share': {
      const root = requireRoot();
      register(root);
      if (args[0] === 'on' || args[0] === 'off') {
        store.writeSettings(root, { share: args[0] === 'on' });
        if (args[0] === 'off') return console.log('Team mode off. Handoffs stay on this machine.');
      } else if (args[0]) throw new Error('Usage: tagteam share [on|off]');
      const h = store.localHandoff(root);
      if (!h) return console.log(`Team mode ${store.readSettings(root).share ? 'on' : 'off'}. No handoff to share yet.`);
      store.writeSharedHandoff(root, h);
      return console.log(`Shared handoff ${h.id} in ${store.sharedHandoffFile(root)}. Commit it so teammates continue from it.${store.readSettings(root).share ? '\nTeam mode on: later agent handoffs are shared too.' : ''}`);
    }

    case 'report': {
      const root = requireRoot();
      return process.stdout.write(prReport(root, opt.base || 'origin/HEAD'));
    }

    case 'dashboard': {
      const port = opt.port === undefined ? 0 : Number(opt.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be a number from 1 to 65535.');
      const { allStatus, serveDashboard, openBrowser } = await import('./dashboard.js');
      if (opt.json) return console.log(JSON.stringify(allStatus(), null, 2));
      const { url } = await serveDashboard({ port });
      console.log(`Dashboard: ${url}\nOnly this computer can open it. Press Ctrl+C to stop.`);
      if (!opt['no-open']) openBrowser(url);
      return;
    }

    case 'sessions': {
      const roots = opt.all ? store.registeredRoots() : [requireRoot()];
      const taskId = process.env.TAGTEAM_TASK;
      const limit = sessionLimit();
      const sessions = roots.flatMap((root) => store.listSessionHandoffs(root, taskId, limit).map((handoff) => ({ root, handoff })))
        .sort((a, b) => b.handoff.id.localeCompare(a.handoff.id, 'en', { numeric: true })).slice(0, limit);
      if (!sessions.length) {
        const scope = taskId ? ` for task "${taskId}"` : '';
        console.log(`No saved sessions${scope}. Run tagteam save to create a checkpoint.`);
      }
      const positions = new Map();
      for (const { root, handoff: h } of sessions) {
        const position = (positions.get(root) ?? 0) + 1;
        positions.set(root, position);
        const detail = h.next_action?.replace(/\s+/g, ' ').trim();
        const short = detail?.length > 100 ? `${detail.slice(0, 97)}…` : detail;
        const title = (h.task?.title ?? 'Local checkpoint').replace(/\s+/g, ' ').trim();
        const label = h.task_id ? `${h.task_id} — ${title}` : title;
        const receipt = opt.details ? handoffReceipt(root, h) : `${handoffTime(h)} | ${label}${opt.all ? ` | ${root}` : ''}`;
        console.log(`[${position}] ${receipt}${h.queued ? ' (pending sync)' : ''}${short ? ` | Next: ${short}` : ''}${opt.details && h.session_id ? ` | session ${h.session_id}` : ''}`);
      }
      return;
    }

    case 'restore': {
      const root = requireRoot();
      const launching = args[1] && (command === 'checkpoint' || command === 'session' || command === 'select');
      store.synchronize(root);
      const handoff = selectHandoff(root, args[0], launching && opt.task ? inheritedTask ?? null : process.env.TAGTEAM_TASK);
      if (!handoff) throw new Error('Handoff not found in this checkout. Run tagteam sessions --all to find its checkout.');
      if (launching) {
        const sameTask = command !== 'checkpoint' && args[0] === handoff.task_id && (!opt.task || opt.task === handoff.task_id);
        const taskId = store.validateTaskId(sameTask ? handoff.task_id : opt.task ?? `checkpoint-${handoff.id.toLowerCase()}`);
        const { run } = await import('./launcher.js');
        const cfg = readConfig();
        if (!Object.hasOwn(cfg.profiles, args[1]) || cfg.profiles[args[1]].agent === 'none') {
          throw new Error(`No runnable profile named "${args[1]}". See: tagteam profile list`);
        }
        if (!sameTask) store.withLock(root, () => {
          if (store.latestHandoff(root, taskId)) throw new Error(`Task "${taskId}" already exists. Use tagteam run with that task or choose a new --task name.`);
          const createdAt = new Date().toISOString();
          const { session_id, transcript_path, ...fields } = handoff;
          store.saveHandoff(root, {
            ...fields, id: createdAt.replace(/[:.]/g, '-'), created_at: createdAt, task_id: taskId,
            source: 'auto', reason: 'restore', carried_from: handoff.carried_from ?? handoff.id,
            fields_at: handoff.fields_at ?? handoff.created_at, fields_git: handoff.fields_git ?? handoff.git,
          });
        });
        process.env.TAGTEAM_TASK = taskId;
        console.log(`Continuing checkpoint ${handoff.id} in task "${taskId}".`);
        return run(root, { profile: args[1], summary: !opt['no-summary'], autoSwitch: Boolean(opt['auto-switch'] || cfg.autoSwitch), addDirs: opt['add-dir'], fresh: opt.fresh });
      }
      return process.stdout.write(contextPack(root, { handoff, maxChars: Infinity }));
    }

    case 'log': {
      const root = requireRoot();
      const ids = store.listHandoffs(root).slice(0, 20);
      if (!ids.length) return console.log('No handoffs yet.');
      for (const id of ids) {
        const h = store.readHandoff(root, id);
        console.log(`${id}  ${h.source.padEnd(5)}  ${h.reason.padEnd(11)}  ${h.task_id ? `[${h.task_id}] ` : ''}${h.task?.title ?? '-'}`);
      }
      return;
    }

    case 'show': {
      const root = requireRoot();
      const h = selectHandoff(root, args[0]);
      if (!h) throw new Error('Handoff not found.');
      return console.log(`${handoffReceipt(root, h)}\n\n${renderHandoff(h)}`);
    }

    case 'constraint':
    case 'constraints': {
      const root = requireRoot();
      const sub = args[0];
      const parsePaths = () => opt.paths?.split(',').map((p) => p.trim()).filter(Boolean);
      const ruleNumber = () => {
        const n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1) throw new Error(`Usage: tagteam constraint ${sub} <number>. See the numbers with: tagteam constraint list`);
        return n;
      };

      if (sub === 'list' || (cmd === 'constraints' && !sub)) {
        const rules = store.listRules(root);
        if (!rules.length) return console.log('No rules saved. Add one with: tagteam constraint "<rule>" [--paths "src/x/**"]');
        if (opt.json) return console.log(JSON.stringify(rules.map(({ at, ...c }) => c), null, 2));
        for (const c of rules) console.log(`${String(c.n).padStart(3)}. ${c.text}\n     ${describeRule(c)}`);
        return console.log('\nChange one: tagteam constraint edit <n> [--text "..."] [--paths "a/**"] [--no-paths] [--warn-only | --block]\nRemove one: tagteam constraint remove <n>');
      }

      if (sub === 'remove' || sub === 'rm') {
        const { before, shared } = store.updateRule(root, ruleNumber(), () => null);
        return console.log(`Removed: "${before.text}"${shared ? `\nIt was a shared rule: commit ${store.sharedConstraintsFile(root)}.` : ''}`);
      }

      if (sub === 'edit') {
        const n = ruleNumber();
        const paths = parsePaths();
        if (opt.paths !== undefined && opt['no-paths']) throw new Error('Use --paths or --no-paths, not both.');
        if (opt['warn-only'] && opt.block) throw new Error('Use --warn-only or --block, not both.');
        if (opt.text === undefined && opt.paths === undefined && !opt['no-paths'] && !opt['warn-only'] && !opt.block) {
          throw new Error('Nothing to change. Pass --text, --paths, --no-paths, --warn-only or --block.');
        }
        const { after, shared } = store.updateRule(root, n, (c) => {
          const next = { ...c };
          if (opt.text !== undefined) {
            if (!opt.text.trim()) throw new Error('--text cannot be empty. To delete the rule use: tagteam constraint remove ' + n);
            next.text = redact(opt.text);
          }
          if (opt['no-paths']) delete next.paths;
          else if (opt.paths !== undefined) {
            if (paths.length) next.paths = paths;
            else delete next.paths;
          }
          if (opt['warn-only']) next.enforce = 'warn';
          if (opt.block) delete next.enforce;
          return next;
        });
        return console.log(`Rule ${n} is now: "${after.text}"\n     ${describeRule(after)}${shared ? `\nShared rule: commit ${store.sharedConstraintsFile(root)}.` : ''}`);
      }

      if (!sub) throw new Error('Usage: tagteam constraint "<text>" [--paths "a/**,b"] | list | edit <n> | remove <n>');
      register(root);
      const paths = parsePaths();
      const c = { text: redact(sub), ...(paths?.length ? { paths } : {}), ...(opt['warn-only'] ? { enforce: 'warn' } : {}) };
      if (opt.shared) store.addSharedConstraint(root, c);
      else if (store.updateProject(root, { constraints: [c] }).queued) return console.log(store.QUEUED);
      console.log(opt.shared ? `Shared constraint saved to ${store.sharedConstraintsFile(root)}. Commit it so teammates and CI (tagteam check) get it.` : 'Constraint saved.');
      if (c.paths && c.enforce !== 'warn') {
        console.log(`Agents are now blocked from editing ${c.paths.join(', ')}. If the rule is about what goes into those files rather than keeping agents out of them, drop the paths: tagteam constraint list, then tagteam constraint edit <n> --no-paths`);
      }
      return;
    }

    case 'decision': {
      const root = requireRoot();
      const sub = opt.why === undefined && args.length === 1 ? args[0] : null;
      if (sub === 'list' || sub === 'remove' || (args[0] === 'remove' && args.length === 2 && opt.why === undefined)) {
        if (args[0] === 'list') {
          const list = store.readDecisions(root);
          if (opt.json) return console.log(JSON.stringify(list, null, 2));
          if (!list.length) return console.log('No decisions saved. Add one with: tagteam decision "<text>" [--why "..."]');
          list.forEach((d, i) => console.log(`${String(i + 1).padStart(3)}. ${d.date}  ${d.decision}${d.why ? `\n       why: ${d.why}` : ''}`));
          return console.log('\nRemove one: tagteam decision remove <n>');
        }
        const n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1) throw new Error('Usage: tagteam decision remove <number>. See the numbers with: tagteam decision list');
        const gone = store.removeDecision(root, n);
        return console.log(`Removed decision ${n}: ${gone.decision}`);
      }
      if (!args[0]) throw new Error('Usage: tagteam decision "<text>" [--why "..."] | list | remove <n>');
      register(root);
      if (store.updateProject(root, { decisions: [{ decision: redact(args[0]), ...(opt.why ? { why: redact(opt.why) } : {}) }] }).queued) return console.log(store.QUEUED);
      return console.log('Decision saved.');
    }

    case 'sync': {
      const { reportSync } = await import('./sync.js');
      return reportSync(requireRoot(), opt);
    }

    case 'doctor': {
      const { diagnose, printDoctor } = await import('./doctor.js');
      process.exitCode = printDoctor(diagnose());
      return;
    }

    case 'mcp': {
      const { startMcp } = await import('./mcp.js');
      return startMcp(opt.repo ?? (process.env.TAGTEAM_ROOT || process.cwd()));
    }

    default:
      throw new Error(`Unknown command: ${cmd}\n\n${HELP}`);
  }
}

// PreToolUse hook: exit 2 with the reason on stderr (Antigravity: a JSON deny) blocks the tool call and tells the agent why.
async function guardHook() {
  const g = await import('./guard.js');
  const hook = normaliseHook(parseJson((await readStdin()) || '{}', 'hook'));
  const deny = (reason) => denyTool(opt.agent, reason);
  const root = gitRoot(hook.cwd || process.cwd());
  if (!root || pluginDefers(root)) return;
  if (['Bash', 'PowerShell', 'run_shell_command'].includes(hook.tool_name)) {
    const { shellWriteTargets } = await import('./shellguard.js');
    const os = await import('node:os');
    const path = await import('node:path');
    const shellCwd = hook.tool_input?.dir_path ? path.resolve(hook.cwd || root, hook.tool_input.dir_path) : hook.cwd || root;
    for (const t of shellWriteTargets(hook.tool_input?.command, shellCwd)) {
      const p = t.path.replace(/^~(?=[\\/]|$)/, os.homedir());
      const abs = path.resolve(t.cwd, p);
      const self = g.selfTarget(root, { file_path: abs });
      const rule = self ? null : g.shellBlockingRule(root, abs);
      if (!self && !rule) continue;
      return deny(self ? g.selfDenyMessage(self) : g.shellDenyMessage(t.path, rule));
    }
    // A test run: remember the code it is about to test, so a later handoff's result can be checked against it.
    try {
      const tr = await import('./testrun.js');
      if (tr.isTestCommand(hook.tool_input?.command, store.latestHandoff(root)?.tests?.command)) tr.recordTestRun(root, hook.tool_input.command);
    } catch {}
    return;
  }
  const self = g.selfTarget(root, { cwd: hook.cwd, ...hook.tool_input });
  if (self) return deny(g.selfDenyMessage(self));
  const file = g.targetPath(root, { cwd: hook.cwd, ...hook.tool_input });
  const rule = g.blockingRule(root, file);
  if (rule) deny(g.denyMessage(file, rule));
  return;
}

function guardFailedMessage(e) {
  const why = String(e?.message ?? e).split('\n')[0];
  return `tagteam guard could not check this action (${why}), so it was blocked to be safe. ` +
    'Ask the user to run "tagteam doctor" in their terminal. To let actions through until it is fixed, they can set TAGTEAM_GUARD=off.';
}

main().catch((e) => {
  console.error(`tagteam: ${e.message}`);
  // Hooks must never break the agent session.
  process.exitCode = hookMode ? 0 : 1;
});
