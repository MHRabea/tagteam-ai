// Local storage under ~/.tagteam/projects/<id>/ (outside the user's repo).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { mergeRule, compareRule, dedupeRules } from './rules.js';
import { hostApp } from './host.js';

// Handoff file format. Bump it when a field changes meaning, and add a step to migrate().
export const SCHEMA = 1;

export const home = () => process.env.TAGTEAM_HOME || path.join(os.homedir(), '.tagteam');

export function projectId(root) {
  const abs = path.resolve(root);
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}

export const projectDir = (root) => path.join(home(), 'projects', projectId(root));
const file = (root, ...parts) => path.join(projectDir(root), ...parts);

export function readJson(f, fallback) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`Cannot read ${f}: ${e.message}`);
  }
}

// Conversations and account folders are in here, so on a shared computer only this user may open it. (Windows already
// keeps the user's home folder private.) A folder chosen with TAGTEAM_HOME keeps the permissions it has.
function privateHome() {
  fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32' && !process.env.TAGTEAM_HOME && fs.statSync(home()).mode & 0o077) fs.chmodSync(home(), 0o700);
}

// Write to a temp file then rename, so a crash never leaves a half-written file.
export function writeFile(f, data) {
  if (path.resolve(f).startsWith(path.resolve(home()) + path.sep)) privateHome();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, f);
}

export const writeJson = (f, obj) => writeFile(f, JSON.stringify(obj, null, 2) + '\n');

export const MEMORY_TEMPLATE = `# Project memory
<!-- Slow-changing facts: architecture, rules, business logic. Edit by hand or via the tagteam MCP tool update_memory. -->
`;

export const isRegistered = (root) => fs.existsSync(file(root, 'project.json'));

export function registeredRoots() {
  const projects = path.join(home(), 'projects');
  if (!fs.existsSync(projects)) return [];
  return fs.readdirSync(projects, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    .map((entry) => readJson(path.join(projects, entry.name, 'project.json'), null)?.root)
    .filter((root) => typeof root === 'string' && path.isAbsolute(root)).sort();
}

export function ensureProject(root, remote = null) {
  const existing = readJson(file(root, 'project.json'), null);
  if (existing) return existing;
  const project = { root: path.resolve(root), remote, created_at: new Date().toISOString() };
  writeJson(file(root, 'project.json'), project);
  if (!fs.existsSync(file(root, 'memory.md'))) writeFile(file(root, 'memory.md'), MEMORY_TEMPLATE);
  return project;
}

export function readMemory(root) {
  try {
    return fs.readFileSync(file(root, 'memory.md'), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}
export const writeMemory = (root, content) => writeFile(file(root, 'memory.md'), content);

export const readConstraints = (root) => readJson(file(root, 'constraints.json'), []);
export function addConstraint(root, c) {
  return withLock(root, () => {
    const { list, changed } = mergeRule(readConstraints(root), c);
    if (changed) writeJson(file(root, 'constraints.json'), list);
    return list;
  });
}

// Opt-in shared constraints, committed with the repo so teammates and CI see the same rules.
// This is the only file tagteam ever writes inside a repo, and only with `--shared`.
export const sharedConstraintsFile = (root) => path.join(root, '.tagteam', 'constraints.json');

export function readSharedConstraints(root) {
  const list = readJson(sharedConstraintsFile(root), []);
  if (!Array.isArray(list)) throw new Error(`${sharedConstraintsFile(root)} must hold a JSON array of { text, paths? }`);
  return list.filter((c) => c && typeof c.text === 'string');
}

export function addSharedConstraint(root, c) {
  const { list, changed } = mergeRule(readSharedConstraints(root), c);
  if (changed) writeJson(sharedConstraintsFile(root), list);
  return list;
}

// Opt-in shared handoff, committed with the repo so a teammate (or their agent) continues from it.
// Private fields stay local: the user's own messages, the transcript path and the session id.
export const sharedHandoffFile = (root) => path.join(root, '.tagteam', 'handoff.json');
const PRIVATE = ['recent_user_messages', 'recent_assistant_message', 'transcript_path', 'session_id', 'snapshot'];

export function writeSharedHandoff(root, h) {
  const out = Object.fromEntries(Object.entries(h).filter(([k]) => !PRIVATE.includes(k)));
  writeJson(sharedHandoffFile(root), out);
  return out;
}

export function readSharedHandoff(root) {
  const h = readJson(sharedHandoffFile(root), null);
  if (!h || typeof h !== 'object' || !h.id) return null;
  // It comes with the repo, so anyone can have written it: it may not name files on this machine.
  return { ...Object.fromEntries(Object.entries(migrate(h)).filter(([k]) => !PRIVATE.includes(k))), shared: true };
}

const settingsFile = (root) => file(root, 'settings.json');
export const readSettings = (root) => readJson(settingsFile(root), {});
export const writeSettings = (root, patch) => writeJson(settingsFile(root), { ...readSettings(root), ...patch });
// The checkout preference (tt destination) wins. Without one, follow how the user works now: from a session in a desktop
// app, open the other desktop app; from a terminal, a terminal.
export function handoffDestination(root, to, host = hostApp()) {
  if (to !== 'codex' && to !== 'claude') return 'terminal';
  const pref = readSettings(root)[to + 'Destination'];
  if (pref === 'desktop' || pref === 'terminal') return pref;
  return host ? 'desktop' : 'terminal';
}

// `tt history off`: nothing of what was said in a session is saved or handed to the next agent in this repo.
export const historyOn = (root) => readSettings(root).history !== false;

// Shared (repo) rules first, then local ones; a local rule that duplicates a shared one is dropped (see rules.js).
export function allConstraints(root) {
  const shared = readSharedConstraints(root).map((c) => ({ ...c, shared: true }));
  return [...shared, ...dedupeRules(readConstraints(root)).filter((c) => !shared.some((x) => compareRule(x, c) === 'same'))];
}

// Every saved rule as the user manages it: shared (repo) rules first, then local ones, numbered from 1.
// Unlike allConstraints this keeps duplicates, so each number maps to one entry in one file.
export function listRules(root) {
  const shared = readSharedConstraints(root).map((c, i) => ({ ...c, shared: true, n: 0, at: i }));
  const local = readConstraints(root).map((c, i) => ({ ...c, shared: false, n: 0, at: i }));
  return [...shared, ...local].map((c, i) => ({ ...c, n: i + 1 }));
}

// Change or remove rule number n (as listRules numbers it). fn gets the rule without its listing fields
// and returns the new rule, or null to remove it. Returns { before, after } with after null on removal.
export function updateRule(root, n, fn) {
  return withLock(root, () => {
    const rule = listRules(root).find((c) => c.n === n);
    if (!rule) throw new Error(`No rule ${n}. See the numbers with: tagteam constraint list`);
    const { shared, n: _n, at, ...before } = rule;
    const after = fn(before);
    const f = shared ? sharedConstraintsFile(root) : file(root, 'constraints.json');
    const list = shared ? readSharedConstraints(root) : readConstraints(root);
    if (after) list[at] = after;
    else list.splice(at, 1);
    writeJson(f, list);
    return { before, after, shared };
  });
}

// Collapse duplicate local rules already saved. Returns how many were removed.
export function dedupeConstraints(root) {
  return withLock(root, () => {
    const list = readConstraints(root);
    const out = dedupeRules(list);
    if (out.length !== list.length) writeJson(file(root, 'constraints.json'), out);
    return list.length - out.length;
  });
}

export const readDecisions = (root) => readJson(file(root, 'decisions.json'), []);
// Delete decision number n (as `tagteam decision list` numbers them, from 1). Returns the removed decision.
export function removeDecision(root, n) {
  return withLock(root, () => {
    const list = readDecisions(root);
    if (!Number.isInteger(n) || n < 1 || n > list.length) throw new Error(`No decision ${n}. See the numbers with: tagteam decision list`);
    const [gone] = list.splice(n - 1, 1);
    writeJson(file(root, 'decisions.json'), list);
    return gone;
  });
}

export function addDecision(root, d) {
  return withLock(root, () => {
    const list = readDecisions(root);
    list.push(d);
    writeJson(file(root, 'decisions.json'), list);
    return list;
  });
}

// --- Lock -------------------------------------------------------------------
// Two agents (or a hook and the CLI) can save at the same time in one repo. Saves read the latest
// handoff and write a new one, so they run under an exclusive lock file. Re-entrant within a process.
const LOCK_WAIT_MS = 10_000;
const LOCK_STALE_MS = 30_000;
const held = new Map();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function withLock(root, fn) {
  const lock = file(root, '.lock');
  if (held.get(lock)) {
    held.set(lock, held.get(lock) + 1);
    try {
      return fn();
    } finally {
      held.set(lock, held.get(lock) - 1);
    }
  }
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // A crashed process leaves its lock behind; saves take milliseconds, so an old lock is stale.
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      } catch {}
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${lock}. Delete it if no tagteam process is running.`);
      sleep(25 + Math.random() * 50);
    }
  }
  held.set(lock, 1);
  try {
    return fn();
  } finally {
    held.delete(lock);
    fs.rmSync(lock, { force: true });
  }
}

// --- Handoffs ---------------------------------------------------------------
// Bring a handoff written by an older tagteam up to SCHEMA. Files with no schema field are version 1.
export function migrate(h) {
  if (!h) return h;
  const v = h.schema ?? 1;
  if (v > SCHEMA) throw new Error(`Handoff ${h.id} uses format ${v}; this tagteam reads up to ${SCHEMA}. Update: npm i -g tagteam-ai`);
  return { ...h, schema: SCHEMA };
}

// Returns the saved handoff. Two saves in the same millisecond get distinct ids (-2, -3, ...).
export function localTimestamp(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return timestamp;
  const minutes = -date.getTimezoneOffset();
  const offset = Math.abs(minutes);
  const pad = (number) => String(number).padStart(2, '0');
  const local = new Date(date.getTime() + minutes * 60_000).toISOString().slice(0, -1);
  return `${local}${minutes < 0 ? '-' : '+'}${pad(Math.floor(offset / 60))}:${pad(offset % 60)}`;
}

export function saveHandoff(root, h) {
  let id = h.id;
  for (let n = 2; fs.existsSync(file(root, 'handoffs', `${id}.json`)); n++) id = `${h.id}-${n}`;
  const out = { ...h, id, schema: SCHEMA, saved_local_at: localTimestamp(h.created_at) };
  writeJson(file(root, 'handoffs', `${id}.json`), out);
  if (!out.task_id) writeJson(file(root, 'latest.json'), out);
  // Team mode: agent and summarizer handoffs are also written to .tagteam/handoff.json.
  if (!out.task_id && out.source !== 'auto' && readSettings(root).share) writeSharedHandoff(root, out);
  return out;
}

// --- Inbox -------------------------------------------------------------------
// Some sandboxes (Codex Work mode in the ChatGPT desktop app) let an agent write only inside the project. A save that
// cannot reach tagteam's data folder goes to .tagteam/inbox in the repo instead, and the next tagteam run that can
// write moves it into place. The inbox has its own .gitignore, so git never lists it.
export const QUEUED = "tagteam's data folder is not writable here (likely a sandbox), so it is queued in .tagteam/inbox in this repo. git ignores that folder, and tagteam moves the handoff into place the next time it runs outside the sandbox. Do not save it anywhere else.";
export const inboxDir = (root) => path.join(root, '.tagteam', 'inbox');
export const homeBlocked = (e) => ['EPERM', 'EACCES', 'EROFS'].includes(e?.code) &&
  (!e.path || path.resolve(e.path).startsWith(path.resolve(home())));

export function queueHandoff(root, h, extra = {}) {
  const dir = inboxDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const f = path.join(dir, `${h.id}.json`);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ handoff: h, ...extra }, null, 2) + '\n');
  fs.renameSync(tmp, f);
  return { ...h, queued: true };
}

// Move queued handoffs into tagteam's data folder. Returns how many moved; leaves them queued if it still can't write.
let importing = false;
export function importInbox(root) {
  const dir = inboxDir(root);
  if (importing || !fs.existsSync(dir)) return 0;
  importing = true;
  let moved = 0;
  try {
    const names = fs.readdirSync(dir).filter((n) => /^[\w-]+\.json$/.test(n)).sort();
    for (const n of names) {
      const f = path.join(dir, n);
      const q = readJson(f, null);
      const h = q?.handoff;
      if (!h || typeof h.id !== 'string' || !/^[\w-]+$/.test(h.id) || typeof h.created_at !== 'string') {
        fs.renameSync(f, `${f}.invalid`);
        continue;
      }
      ensureProject(root, q.remote ?? null);
      withLock(root, () => {
        const { queued, ...clean } = migrate(h);
        saveHandoff(root, clean);
        const date = clean.created_at.slice(0, 10);
        for (const d of q.decisions ?? []) addDecision(root, { date, ...d });
        for (const c of q.constraints ?? []) addConstraint(root, c);
      });
      fs.rmSync(f, { force: true });
      moved++;
    }
    if (!fs.readdirSync(dir).some((n) => n !== '.gitignore')) {
      fs.rmSync(dir, { recursive: true, force: true });
      const parent = path.dirname(dir);
      if (!fs.readdirSync(parent).length) fs.rmdirSync(parent);
    }
  } catch (e) {
    if (!homeBlocked(e)) throw e;
  } finally {
    importing = false;
  }
  return moved;
}

export const localHandoff = (root) => (importInbox(root), migrate(readJson(file(root, 'latest.json'), null)));

export function validateTaskId(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
    throw new Error('Use a task ID of 1–64 lowercase letters, digits, or hyphens, starting with a letter or digit.');
  }
  return id;
}

const sessionFile = (root, sessionId) =>
  file(root, 'sessions', createHash('sha256').update(sessionId).digest('hex') + '.json');

export function bindSession(root, sessionId, taskId) {
  writeJson(sessionFile(root, sessionId), { task_id: validateTaskId(taskId) });
}

export function sessionTask(root, sessionId) {
  if (typeof sessionId === 'string' && sessionId) return readJson(sessionFile(root, sessionId), null)?.task_id;
}

// The newest of this machine's latest handoff and the repo's shared one (a teammate's, after a pull).
export function latestHandoff(root, taskId = process.env.TAGTEAM_TASK) {
  if (taskId !== undefined) validateTaskId(taskId);
  importInbox(root);
  let local;
  if (taskId === undefined) local = localHandoff(root);
  else {
    for (const id of listHandoffs(root)) {
      const h = readHandoff(root, id);
      if (h?.task_id === taskId && (!local || h.created_at > local.created_at ||
        (h.created_at === local.created_at && h.id.localeCompare(local.id, 'en', { numeric: true }) > 0))) local = h;
      if (local && id < local.created_at.replace(/[:.]/g, '-')) break;
    }
  }
  let shared = null;
  try {
    shared = readSharedHandoff(root);
  } catch {}
  if (shared?.task_id !== taskId) shared = null;
  if (!shared || (local && local.created_at >= shared.created_at)) return local;
  return shared;
}

export function readHandoff(root, id) {
  if (!/^[\w-]+$/.test(id)) throw new Error(`Invalid handoff id: ${id}`);
  return migrate(readJson(file(root, 'handoffs', `${id}.json`), null));
}

// Newest first. Ids are ISO timestamps, so name order is time order.
export function listHandoffs(root) {
  importInbox(root);
  let names;
  try {
    names = fs.readdirSync(file(root, 'handoffs'));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

export function listSessionHandoffs(root, taskId, limit = Infinity) {
  const matches = [];
  for (const id of listHandoffs(root)) {
    const handoff = readHandoff(root, id);
    if (!handoff || (taskId && handoff.task_id !== taskId)) continue;
    matches.push(handoff);
    if (matches.length === limit) break;
  }
  return matches;
}

// True the first time it is asked for this kind and session, false after: for things done once per session.
const onceFile = (root) => file(root, 'once.json');
export function firstForSession(root, kind, sessionId, now = Date.now()) {
  return withLock(root, () => {
    const all = Object.fromEntries(Object.entries(readJson(onceFile(root), {})).filter(([, at]) => now - Date.parse(at) < COMPACTION_TTL_MS));
    const key = `${kind}:${sessionId}`;
    if (all[key]) return false;
    writeJson(onceFile(root), { ...all, [key]: new Date(now).toISOString() });
    return true;
  });
}

// Sessions whose compaction summary is still to be checked: { session_id: { transcript, at } }. An entry older than a
// day is dropped, so a session that never sends another prompt leaves nothing behind for long.
const COMPACTION_TTL_MS = 24 * 60 * 60 * 1000;
const compactionFile = (root) => file(root, 'compaction-checks.json');
function liveCompactions(root) {
  const all = readJson(compactionFile(root), {});
  return Object.fromEntries(Object.entries(all).filter(([, v]) => Date.now() - Date.parse(v?.at) < COMPACTION_TTL_MS));
}
export function markCompaction(root, sessionId, transcript) {
  if (!sessionId || !transcript) return;
  withLock(root, () => writeJson(compactionFile(root), { ...liveCompactions(root), [sessionId]: { transcript, at: new Date().toISOString() } }));
}
// The transcript to check for this session, removed from the list; null if none.
export function takeCompaction(root, sessionId) {
  if (!sessionId || !fs.existsSync(compactionFile(root))) return null;
  return withLock(root, () => {
    const live = liveCompactions(root);
    const entry = live[sessionId];
    if (!entry) return null;
    delete live[sessionId];
    writeJson(compactionFile(root), live);
    return entry.transcript;
  });
}
