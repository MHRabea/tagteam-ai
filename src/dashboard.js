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
const CLOSED = new Set(['session_end', 'switch']); // switch: saved by tagteam run after the agent exited
const BY_HAND = new Set(['save', 'attach']); // the user saved: says nothing about an agent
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
    // The other way round: the newest save is the agent's own, and this is the session it was made in.
    if (!s && key && last && !last.id && last.file && last.file === h.transcript_path) s = last;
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
  const closed = CLOSED.has(s.reason);
  const ended = (closed || s.reason === 'checkpoint') && !(touched > saved + MIN && now - touched < 5 * MIN);
  const at = ended ? saved : Math.max(saved, touched);
  if (now - at < 2 * DAY && stoppedOnLimit(s.file, touched)) return { state: 'limit', at };
  if (ended) return { state: closed ? 'ended' : 'turn', at };
  return { state: now - at < 15 * MIN && !(BY_HAND.has(s.reason) && touched < saved) ? 'working' : 'quiet', at };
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

// Who had the repo when, over the last week: runs of saves by one agent with no long break in between.
// Only names and times are kept; reading is capped, because a busy repo saves hundreds of times a week.
const RUN_GAP = 45 * MIN;
const holders = new Map();
export function activityOf(root, now = Date.now()) {
  const runs = [];
  for (const id of store.listHandoffs(root).slice(0, 400)) {
    const t = Date.parse(id.replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z.*$/, '$1T$2:$3:$4.$5Z'));
    if (!Number.isFinite(t)) continue;
    if (t < now - 7 * DAY) break;
    const key = `${root}\n${id}`;
    if (!holders.has(key)) {
      const h = store.readHandoff(root, id);
      // An agent's own save can carry any name: without a session, only a name we know counts.
      holders.set(key, h && !BY_HAND.has(h.reason) && (h.session_id || Object.hasOwn(AGENTS, h.agent)) ? agentName(h.agent) : null);
    }
    const agent = holders.get(key);
    const last = runs.at(-1);
    if (last && last.from - t < RUN_GAP && (!agent || agent === last.agent)) last.from = t;
    else if (agent) runs.push({ agent, from: t, to: t });
  }
  return runs;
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
    rules: { total: store.allConstraints(root).length, touched: guard.map((g) => ({ rule: g.constraint, files: g.files.slice(0, 5), more: Math.max(0, g.files.length - 5) })) },
    done: h.completed ?? [], activity: activityOf(root, now),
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

// One pass over all repos (runs in the worker). Each look costs several git commands, so only repos
// used in the last hour are looked at every time; the others every minute, or every five when not used today.
const seen = new Map();
export function refresh(post, now = Date.now()) {
  const roots = dashboardRoots();
  post({ roots: roots.map((r) => r.root) });
  for (const { root, at } of roots) {
    const old = seen.get(root);
    const every = now - at < 60 * MIN ? 0 : now - at < DAY ? MIN : 5 * MIN;
    if (old && old.at === at && now - old.checked < every) continue;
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
  let rest = 0; // after a slow pass, wait longer: never more than about a quarter of the time is spent looking
  let asked = 0;
  let worker;
  let failure = null;
  // Work only while someone is looking: each request for data asks for the next pass.
  const ask = () => {
    if (busy || Date.now() - finished < rest) return;
    busy = true;
    asked = Date.now();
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
  }).catch((e) => {
    throw e.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. Is a dashboard already open? Stop it, or leave --port out to use a free one.`) : e;
  });
  worker = new Worker(new URL('./dashboard-worker.js', import.meta.url), { env: { ...process.env } });
  worker.unref();
  worker.on('error', (e) => (failure = e.message));
  worker.on('message', (m) => {
    if (m.roots) roots = m.roots;
    if (m.row) rows.set(m.row.root, m.row);
    if (m.done || m.failed) {
      busy = false;
      finished = Date.now();
      rest = Math.min(Math.max(4000, 3 * (finished - asked)), 30_000);
      ready ||= Boolean(m.done);
      failure = m.failed ?? null;
    }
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
