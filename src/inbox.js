// Checkout-private outbox. Treat even ignored files as untrusted. No paths
// from an envelope are used to open files (in particular transcript_path).
import { mergeRule } from './rules.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { git, tryGit } from './git.js';
import { redactDeep } from './redact.js';
import { handoffFields } from './handoff-schema.js';
import * as store from './store.js';

export const inboxDir = root => path.join(root, '.tagteam', 'inbox');
const digest = s => createHash('sha256').update(s).digest('hex');
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const state = z.object({
  head: oid.nullable(), dirty_files: z.array(z.string()), diff_hash: z.string(),
});
const gitState = state.extend({ branch: z.string().nullable(), diff_stat: z.string() });
const { decisions, tests } = handoffFields;
const checkpoint = z.object(handoffFields).omit({ decisions: true, constraints: true, tests: true }).partial().extend({
  id: z.string(), created_at: z.string().datetime(), schema: z.literal(1).optional(),
  source: z.enum(['auto', 'summary', 'agent']), reason: z.string(), agent: z.string(),
  task_id: z.string().optional(), session_id: z.string().nullish(), snapshot: oid.optional(),
  git: gitState, fields_git: gitState.optional(), fields_at: z.string().optional(), carried_from: z.string().optional(),
  recent_user_messages: z.array(z.string()).optional(), recent_assistant_message: z.string().optional(),
  tests: tests.unwrap().extend({ ran_on: state.extend({ command: z.string(), at: z.string() }).optional() }).optional(),
});
const envelope = z.object({
  project: z.string().optional(), handoff: checkpoint.optional(), decisions,
  constraints: z.array(z.object({ text: z.string(), paths: z.array(z.string()).optional(), enforce: z.enum(['warn','block']).optional() })).default([]),
  memory: z.object({ base: z.string(), content: z.string(), append: z.boolean().optional(), result: z.string().optional() }).optional(),
  created_at: z.string().datetime().optional(),
});
const stamp = time => time.replace(/[:.]/g, '-');
export const newer = (a, b) => !b || a.created_at > b.created_at ||
  (a.created_at === b.created_at && a.id.localeCompare(b.id, 'en', { numeric: true }) > 0);
const MAX_BYTES = 8 * 1024 * 1024;
function plain(f, directory = false) {
  const st = fs.lstatSync(f, { throwIfNoEntry: false });
  if (st && (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1 || st.size > MAX_BYTES))
    throw new Error('Unsafe inbox path or file size');
  return Boolean(st);
}

// Windows briefly refuses to open a file another process is renaming into place.
function readIgnore(f) {
  for (let i = 0; ; i++) {
    try { return fs.readFileSync(f, 'utf8'); }
    catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

function safeDir(root, create = false) {
  const dir = inboxDir(root);
  for (const p of [path.dirname(dir), dir]) {
    if (plain(p, true)) continue;
    if (!create) return false;
    try { fs.mkdirSync(p, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!plain(p, true)) throw new Error('Inbox unavailable');
  }
  if (git(root, 'ls-files', '--', '.tagteam/inbox')) throw new Error('Refusing tracked inbox files');
  const ignore = path.join(dir, '.gitignore');
  if (!plain(ignore)) {
    if (!create) return false;
    // Written whole, then renamed into place: a concurrent process must never see an empty .gitignore (found in CI:
    // the second of two saves read it between create and write, and refused the inbox).
    const tmp = `${ignore}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, '*\n', { mode: 0o600 });
    try { if (!plain(ignore)) fs.renameSync(tmp, ignore); }
    catch (e) { if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code) || !plain(ignore)) throw e; }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  if (!plain(ignore) || readIgnore(ignore).trim() !== '*' ||
      tryGit(root, 'check-ignore', '--', '.tagteam/inbox/private.json') === null)
    throw new Error('Inbox must be Git-ignored');
  return true;
}

function validate(root, data, id) {
  const q = envelope.parse(redactDeep(data));
  if (!q.handoff && !q.memory && !q.decisions.length && !q.constraints.length) throw new Error('Empty queue item');
  const h = q.handoff;
  if (q.project !== store.projectId(root)) {
    // 0.9.7 had no checkout binding. Only accept its original shape with a local commit.
    if (q.project !== undefined || !h?.git.head || q.memory ||
        tryGit(root, 'cat-file', '-e', h.git.head + '^{commit}') === null) throw new Error('Wrong checkout');
  }
  // Input defaults (such as empty lists) must not change an already
  // persisted record when recovering from a partial write.
  if (h) {
    for (const key of Object.keys(h)) if (!Object.hasOwn(data.handoff, key)) delete h[key];
    if (h.task && !Object.hasOwn(data.handoff.task, 'acceptance')) delete h.task.acceptance;
  }
  if (h?.task_id !== undefined) store.validateTaskId(h.task_id);
  const time = h?.created_at ?? q.created_at;
  if (!time || new Date(time).toISOString() !== time ||
      !new RegExp('^' + stamp(time) + '(-[0-9]+)?$').test(id) || (h && h.id !== id))
    throw new Error('Invalid checkpoint identity');
  if (h && !store.historyOn(root)) {
    delete h.recent_user_messages;
    delete h.recent_assistant_message;
  }
  return q;
}

export function enqueue(root, data, retry = false) {
  safeDir(root, true);
  const dir = inboxDir(root);
  const time = data.handoff?.created_at ?? new Date().toISOString();
  const base = retry ? data.handoff.id : stamp(time);
  if (retry && !new RegExp('^' + stamp(time) + '(-[0-9]+)?$').test(base)) throw new Error('Invalid retry ID');
  for (let n = 1; ; n++) {
    if (retry && n > 1) throw new Error('Checkpoint ID already reserved');
    const id = retry ? base : base + '-' + (2 * n);
    const dest = path.join(dir, id + '.json');
    if (!retry && fs.existsSync(path.join(store.projectDir(root), 'handoffs', base + '-' + (2 * n + 1) + '.json'))) continue;
    if (fs.existsSync(dest) || (!retry && fs.existsSync(path.join(store.projectDir(root), 'handoffs', id + '.json')))) continue;
    const q = validate(root, { ...data, project: store.projectId(root), created_at: time,
      handoff: data.handoff && { ...data.handoff, id } }, id);
    const bytes = JSON.stringify(q, null, 2) + '\n';
    if (Buffer.byteLength(bytes) > MAX_BYTES) throw new Error('Handoff exceeds inbox size limit');
    // Exclusive staging reserves the ID. A crash leaves an ignored .tmp,
    // never a partially readable checkpoint. Do not depend on hard links.
    const tmp = dest + '.tmp';
    let fd;
    try { fd = fs.openSync(tmp, 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') continue; throw e; }
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (fs.existsSync(dest) || (!retry && fs.existsSync(path.join(store.projectDir(root), 'handoffs', id + '.json')))) {
      fs.unlinkSync(tmp);
      continue;
    }
    fs.renameSync(tmp, dest);
    return { ...q.handoff, id, queued: true };
  }
}

export function hasEntries(root) {
  if (!fs.existsSync(inboxDir(root))) return false;
  try {
    return plain(path.join(root, '.tagteam'), true) && plain(inboxDir(root), true) &&
      fs.readdirSync(inboxDir(root)).some(name => name.endsWith('.json'));
  } catch { return true; } // report unsafe inbox through scan()
}

export function scan(root) {
  const entries = [], errors = [];
  try {
    if (!hasEntries(root)) return { entries, errors };
    if (!safeDir(root)) return { entries, errors: fs.existsSync(inboxDir(root)) ? ['Missing inbox ignore file'] : [] };
    const dir = inboxDir(root);
    for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort((a,b) => a.localeCompare(b,'en',{numeric:true}))) {
      const f = path.join(dir, name);
      try {
        if (!plain(f)) continue;
        const raw = fs.readFileSync(f, 'utf8');
        const id = name.slice(0, -5);
        entries.push({ f, id, raw, ...validate(root, JSON.parse(raw), id) });
      } catch (e) { if (e.code !== 'ENOENT') errors.push('Invalid or unreadable inbox entry'); }
    }
  } catch (e) { errors.push(e.code ?? 'Unsafe or inaccessible inbox'); }
  return { entries, errors };
}

export function withUpdates(base, q) {
  const date = (q.handoff?.created_at ?? q.created_at).slice(0, 10);
  const out = { ...base };
  for (const d of q.decisions) {
    const item = { date, ...d };
    if (!out.decisions.some(x => equal(x, item))) out.decisions = [...out.decisions, item];
  }
  for (const c of q.constraints) out.constraints = mergeRule(out.constraints, c).list;
  if (q.memory && digest(out.memory) !== (q.memory.result ?? digest(q.memory.content))) {
    if (digest(out.memory) !== q.memory.base) out.conflict = true;
    else out.memory = q.memory.append ? out.memory.trimEnd() + '\n\n' + q.memory.content : q.memory.content;
  }
  return out;
}
// Queue only the new text. The two hashes distinguish retry from a
// competing edit without copying the entire private memory into the checkout.
export function memoryChange(before, content, append) {
  const result = append ? before.trimEnd() + '\n\n' + content : content;
  return { base: digest(before), content, append, result: digest(result) };
}

export function synchronize(root) {
  const result = { moved: 0, errors: [] };
  if (!hasEntries(root)) return result;
  try {
    store.withLock(root, () => {
      const { entries, errors } = scan(root);
      result.errors.push(...errors);
      for (const q of entries) {
        try {
          store.ensureProject(root);
          if (q.handoff) store.persistQueued(root, q.handoff);
          store.persistUpdates(root, q);
          const receipt = path.join(store.projectDir(root), 'last-sync.json');
          store.writeJson(receipt, { id: q.id, at: new Date().toISOString() });
          if (!plain(q.f) || fs.readFileSync(q.f, 'utf8') !== q.raw) throw new Error('Inbox changed');
          fs.unlinkSync(q.f);
          result.moved++;
        } catch (e) {
          result.errors.push(e.code ?? 'Persistence conflict or verification failed');
          if (store.homeBlocked(e)) break;
        }
      }
    });
  } catch (e) { result.errors.push(e.code ?? 'Storage unavailable'); }
  return result;
}

export function fallbackStatus(root) {
  try {
    if (safeDir(root)) return 'Git-ignored';
    if (fs.existsSync(inboxDir(root))) return 'missing .gitignore';
    return 'not initialized';
  } catch { return 'unsafe or inaccessible'; }
}
