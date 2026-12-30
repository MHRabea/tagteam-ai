// `tt dashboard`: a local page with every repo tagteam knows, what its agents are doing and what needs the user.
// It only looks: it has no buttons that act, and it answers only this computer, on an address with a random part.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import * as store from './store.js';
import { gitState, isAncestor, tryGit } from './git.js';
import { computeDrift, checkGuardrails, touchedFiles } from './handoff.js';
import { changedAfterRun } from './testrun.js';
import { readDelegation, delegationState } from './delegate.js';
import { runningAgents } from './running.js';
import { detectLimit } from './transcript.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const RECENT_HANDOFFS = 60; // enough for the last few sessions; a busy repo has thousands
const TURN_ENDED = new Set(['checkpoint', 'session_end']);
const AGENTS = { 'claude-code': 'Claude Code', claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', antigravity: 'Antigravity', opencode: 'OpenCode' };
const agentName = (a) => AGENTS[a] ?? a ?? 'Agent';

const mtime = (f) => {
  try {
    return f ? fs.statSync(f).mtimeMs : 0;
  } catch {
    return 0;
  }
};

// A transcript only has to be read again after it changed.
const limits = new Map();
function stoppedOnLimit(file, at) {
  if (!at) return false;
  if (limits.get(file)?.at !== at) limits.set(file, { at, hit: Boolean(detectLimit(file, 1024 * 1024)) });
  return limits.get(file).hit;
}

// Group the newest handoffs into sessions, newest first. A save without a session id (an agent's own, over MCP)
// belongs to the session of the same task next to it, or stands alone.
export function sessionsOf(handoffs) {
  const out = [];
  const known = new Map();
  for (const h of handoffs) {
    const key = h.session_id;
    let s = key ? known.get(key) : null;
    const last = out.at(-1);
    if (!s && !key && last && last.task_id === h.task_id) s = last;
    if (!s) {
      s = { agent: h.agent, task_id: h.task_id, title: h.task?.title ?? null, reason: h.reason, file: h.transcript_path ?? null, last: h.created_at, saves: 0 };
      out.push(s);
    }
    if (key && !known.has(key)) known.set(key, s);
    // The session itself says which agent it is; an agent's own save can carry any name.
    if (key && !s.id) Object.assign(s, { id: key, agent: h.agent, reason: s.saves ? s.reason : h.reason, file: h.transcript_path ?? s.file });
    s.first = h.created_at;
    s.saves++;
  }
  return out;
}

// working: the agent is busy. turn: it finished its turn. limit: it stopped on a usage limit. quiet: it was busy, then
// nothing more was heard (closed, or waiting for a permission). ended: the session was closed.
export function sessionState(s, now = Date.now()) {
  const saved = Date.parse(s.last);
  const touched = mtime(s.file);
  // Reopening a finished session also writes to its transcript, so only fresh, later writes mean new work.
  const ended = TURN_ENDED.has(s.reason) && !(touched > saved + MIN && now - touched < 5 * MIN);
  const at = ended ? saved : Math.max(saved, touched);
  if (now - at < 2 * DAY && stoppedOnLimit(s.file, touched)) return { state: 'limit', at };
  if (ended) return { state: s.reason === 'session_end' ? 'ended' : 'turn', at };
  return { state: now - at < 15 * MIN ? 'working' : 'quiet', at };
}

function testsOf(root, h, git) {
  const t = h?.tests;
  if (!t || t.result === 'not_run') return { result: 'none' };
  const base = h.fields_git || h.git;
  const changed = Boolean(changedAfterRun(root, h)) || (base && (base.head !== git.head || base.diff_hash !== git.diff_hash));
  return { result: t.result, command: t.command ?? null, changed: Boolean(changed), seen: Boolean(t.ran_on) };
}

function delegationsOf(root, now) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(store.projectDir(root), 'delegations')).filter((n) => n.endsWith('.json'));
  } catch {}
  return names.flatMap((n) => {
    try {
      const r = readDelegation(root, n.slice(0, -5));
      const at = mtime(path.join(store.projectDir(root), 'delegations', n));
      if (!r || (r.state !== 'running' && now - at > 3 * DAY)) return [];
      const state = delegationState(r);
      // Merged, or its branch deleted: the user has dealt with it.
      if (state !== 'running' && (tryGit(root, 'rev-parse', '--verify', '--quiet', `refs/heads/${r.branch}`) === null || (r.ok && isAncestor(root, r.branch)))) return [];
      return [{ id: r.task_id, to: r.to, branch: r.branch, state: state === 'running' || state === 'interrupted' ? state : r.ok ? 'done' : 'failed', at }];
    } catch {
      return [];
    }
  });
}

const read = new Map(); // handoffs never change once saved
function recentHandoffs(root) {
  return store.withView(root, () => store.listHandoffs(root).slice(0, RECENT_HANDOFFS).flatMap((id) => {
    const key = `${root}\n${id}`;
    let h = read.get(key);
    if (!h) {
      h = store.readHandoff(root, id);
      if (!h) return [];
      if (!h.queued) read.set(key, h);
    }
    return [h];
  }));
}

// Everything the page shows about one repo. Titles and next steps were redacted when they were saved; what the user
// and the agent said to each other is not included.
export function repoStatus(root, now = Date.now()) {
  const row = { root, name: path.basename(root), attention: [], sessions: [], running: [], delegations: [], drift: [], pending: [] };
  const handoffs = recentHandoffs(root);
  const h = handoffs[0];
  row.running = runningAgents(root).map(({ profile, agent, task, started_at }) => ({ profile, agent: agentName(agent), task: task ?? null, started_at }));
  row.delegations = delegationsOf(root, now);
  if (!h) return { ...row, state: row.running.length ? 'open' : 'none', at: row.running[0] ? Date.parse(row.running[0].started_at) : 0 };

  const git = gitState(root);
  const guard = checkGuardrails(store.allConstraints(root), touchedFiles(root, h, git));
  const sessions = sessionsOf(handoffs).slice(0, 6).map(({ file, id, ...s }) => ({ ...s, agent: agentName(s.agent), ...sessionState({ ...s, file }, now) }));
  const newest = sessions[0];
  const busy = sessions.find((s) => s.state === 'working');
  const at = Math.max(...sessions.map((s) => s.at), ...row.running.map((r) => Date.parse(r.started_at)));
  const recent = now - at < 7 * DAY;
  Object.assign(row, {
    branch: git.branch, dirty: git.dirty_files.length, sessions, at,
    title: h.task?.title ?? null, task_id: h.task_id ?? null, next: h.next_action ?? null,
    tests: testsOf(root, h, git), drift: computeDrift(root, h, git, now),
    pending: (h.pending_checks ?? []).map((c) => c.check), issues: h.known_issues ?? [],
  });

  const need = (kind, text) => row.attention.push({ kind, text });
  // Another session's turn counts only for an hour: after that the user has most likely moved on from it.
  sessions.forEach((s, i) => {
    const which = i && s.title ? ` on “${s.title}”` : '';
    if (s.state === 'limit' && (!i || now - s.at < 60 * MIN)) need('limit', `${s.agent} stopped on a usage limit${which}.`);
    if (s.state === 'turn' && now - s.at < (i ? 60 * MIN : DAY)) need('turn', `${s.agent} finished its turn${which}.`);
  });
  if (recent) for (const g of guard) need('rule', `Rule “${g.constraint}” is touched: ${g.files.slice(0, 3).join(', ')}${g.files.length > 3 ? ` and ${g.files.length - 3} more` : ''}.`);
  if (recent && row.tests.result === 'fail') need('tests', row.tests.changed ? 'Tests failed on their last run. The code has changed since.' : 'Tests are failing.');
  for (const d of row.delegations) {
    if (d.state === 'done') need('delegate', `${d.to} finished “${d.id}”. Review branch ${d.branch}.`);
    if (d.state === 'failed') need('delegate', `${d.to} had problems with “${d.id}”. See: tt delegate status ${d.id}`);
    if (d.state === 'interrupted') need('delegate', `“${d.id}” was cut off before it finished.`);
  }
  row.state = busy || row.delegations.some((d) => d.state === 'running') ? 'working' : row.running.length && !['turn', 'limit'].includes(newest.state) ? 'open' : newest.state;
  return row;
}

const safeStatus = (root) => {
  try {
    return repoStatus(root);
  } catch (e) {
    return { root, name: path.basename(root), state: 'error', at: 0, error: e.message.split('\n')[0].slice(0, 200), attention: [], sessions: [], running: [], delegations: [], drift: [], pending: [] };
  }
};

// Repos that still exist, the most recently used first.
export const dashboardRoots = () => store.registeredRoots().filter((r) => fs.existsSync(path.join(r, '.git')))
  .map((root) => ({ root, at: Math.max(mtime(path.join(store.projectDir(root), 'handoffs')), mtime(path.join(store.projectDir(root), 'running'))) }))
  .sort((a, b) => b.at - a.at);

// git's optional index refresh takes a lock. Skipping it means the page can never make an agent's commit fail.
export const prepareEnv = (env = process.env) => {
  env.GIT_OPTIONAL_LOCKS = '0';
  delete env.TAGTEAM_TASK;
};

export function allStatus() {
  prepareEnv();
  return dashboardRoots().map(({ root }) => safeStatus(root));
}

// One pass over all repos (runs in the worker). A repo nobody used today is looked at again only every five minutes.
const seen = new Map();
export function refresh(post, now = Date.now()) {
  const roots = dashboardRoots();
  post({ roots: roots.map((r) => r.root) });
  for (const { root, at } of roots) {
    const old = seen.get(root);
    if (old && old.at === at && now - at > DAY && now - old.checked < 5 * MIN) continue;
    seen.set(root, { at, checked: now });
    post({ row: safeStatus(root) });
  }
  post({ done: true });
}

const PAGE = new URL('../templates/dashboard.html', import.meta.url);
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Starts the page; resolves to { url, close }. git is slow on some repos, so a worker looks and this only answers.
export async function serveDashboard({ port = 0 } = {}) {
  const token = randomBytes(18).toString('base64url');
  const rows = new Map();
  let roots = [];
  let ready = false;
  let busy = false;
  let finished = 0;
  const worker = new Worker(new URL('./dashboard-worker.js', import.meta.url), { env: { ...process.env } });
  worker.unref();
  let failure = null;
  worker.on('error', (e) => (failure = e.message));
  worker.on('message', (m) => {
    if (m.roots) roots = m.roots;
    if (m.row) rows.set(m.row.root, m.row);
    if (m.done || m.failed) {
      busy = false;
      finished = Date.now();
      ready ||= Boolean(m.done);
      failure = m.failed ?? null;
    }
  });
  // Work only while someone is looking: each request for data asks for the next pass.
  const ask = () => {
    if (busy || Date.now() - finished < 4000) return;
    busy = true;
    worker.postMessage('refresh');
  };

  const server = http.createServer((req, res) => {
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin' };
    const reply = (code, type, body, extra = {}) => res.writeHead(code, { ...headers, 'content-type': `${type}; charset=utf-8`, ...extra }).end(body);
    // The Host check stops a website from reaching this page through a name that points at 127.0.0.1.
    const own = server.address().port;
    if (![`127.0.0.1:${own}`, `localhost:${own}`].includes(req.headers.host)) return reply(403, 'text/plain', 'Forbidden');
    if (req.method !== 'GET') return reply(405, 'text/plain', 'Read only');
    const [, key = '', page = ''] = req.url.split('?')[0].split('/');
    if (!same(key, token)) return reply(404, 'text/plain', 'Not found. Open the address that tt dashboard printed.');
    if (page === 'data') {
      ask();
      return reply(200, 'application/json', JSON.stringify({ ready, failure, total: roots.length, repos: roots.map((r) => rows.get(r)).filter(Boolean) }));
    }
    if (page) return reply(404, 'text/plain', 'Not found');
    const nonce = randomBytes(12).toString('base64');
    return reply(200, 'text/html', fs.readFileSync(PAGE, 'utf8').replaceAll('{{nonce}}', nonce), {
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/${token}/`,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await worker.terminate();
    },
  };
}

export function openBrowser(url, platform = process.platform) {
  const [cmd, args] = platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(cmd, args, { windowsHide: true }, () => {}); // the address is printed too
}
