// Read agent transcripts (Claude Code and Codex JSONL) into [{ role, text }]. No LLM needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitRoot } from './git.js';

// Harness-injected text (slash-command wrappers, reminders, Codex environment context).
const WRAPPER = /^<(command-|local-command|system-reminder|user-prompt-submit-hook|bash-|environment_context|user_instructions|turn_aborted|task-notification)/;

const partsText = (c) =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.filter((p) => ['text', 'input_text', 'output_text'].includes(p.type)).map((p) => p.text).join('\n')
      : '';

function entry(e) {
  // Claude Code: { type: 'user'|'assistant', message: { role, content } }
  if ((e.type === 'user' || e.type === 'assistant') && e.message) {
    if (e.isMeta || e.isCompactSummary || e.isSidechain) return null;
    return { role: e.message.role, text: partsText(e.message.content) };
  }
  // Codex rollout: { type: 'response_item', payload: { type: 'message', role, content } } (older files: no wrapper)
  const m = e.type === 'response_item' ? e.payload : e;
  if (m?.type === 'message' && (m.role === 'user' || m.role === 'assistant')) return { role: m.role, text: partsText(m.content) };
  return null;
}

export function readTranscript(file) {
  let text;
  try {
    // shortcut: reads the whole transcript; stream from the end if transcripts reach hundreds of MB.
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const m = entry(e);
    const t = m?.text?.trim();
    if (!t || WRAPPER.test(t) || (m.role !== 'user' && m.role !== 'assistant')) continue;
    out.push({ role: m.role, text: t });
  }
  return out;
}

// The folder a session started in: Claude Code writes cwd on its entries, Codex in session_meta. Claude Code can put
// hundreds of KB of metadata lines (title, mode, tools) before the first entry with a cwd, so read on in chunks.
// { cwd, known }: known is false when the file was too big to find one; cwd null and known true: it has none.
const START_SCAN_BYTES = 16 * 1024 * 1024;
export function sessionStart(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return { cwd: null, known: true };
  }
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let pos = 0;
    let rest = '';
    while (pos < START_SCAN_BYTES) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) return { cwd: null, known: true };
      pos += n;
      const lines = (rest + buf.toString('utf8', 0, n)).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        if (!line.includes('"cwd"')) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        const cwd = e?.type === 'session_meta' ? e.payload?.cwd : e?.cwd;
        if (typeof cwd === 'string' && cwd) return { cwd: cwd.replace(/^\\\\\?\\/, ''), known: true };
      }
    }
    return { cwd: null, known: false };
  } finally {
    fs.closeSync(fd);
  }
}
export const sessionStartCwd = (file) => sessionStart(file).cwd;

const samePath = (p) => {
  const s = path.resolve(p);
  return process.platform === 'win32' ? s.toLowerCase() : s;
};

// Whether a session's conversation may be saved for this repo: only if the session started inside it.
// A session that started elsewhere and only ran commands here (its hooks then fire with this cwd)
// must not leave its conversation about another project in this one.
// A transcript that names no folder at all (other agents, old files) is allowed; one too big to tell is not.
export function transcriptBelongs(file, root) {
  const { cwd, known } = sessionStart(file);
  if (!known) return false;
  if (!cwd || !path.isAbsolute(cwd)) return true;
  const c = samePath(cwd);
  const r = samePath(root);
  return c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

export function recentUserMessages(file, n = 5, max = 500, messages = readTranscript(file)) {
  return messages
    .filter((m) => m.role === 'user')
    .slice(-n)
    .map((m) => (m.text.length > max ? `${m.text.slice(0, max)}…` : m.text));
}

// Explicit import for an already running session. Match transcript metadata before
// importing any text, and keep only bounded user messages in the local handoff.
export function attachedMessages(file, sessionId, root) {
  const entries = fs.readFileSync(file, 'utf8').split('\n').flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const matches = new Map();
  const matchesRoot = (cwd) => {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
    if (!matches.has(cwd)) matches.set(cwd, gitRoot(cwd) === root);
    return matches.get(cwd);
  };
  const meta = entries.find((line) => line?.type === 'session_meta');
  const matching = meta
    ? (meta.payload?.id === sessionId && matchesRoot(meta.payload.cwd) ? entries : [])
    : entries.filter((line) => line?.sessionId === sessionId && matchesRoot(line.cwd));
  if (!matching.length) throw new Error('Transcript metadata does not match the selected session ID and checkout.');
  const messages = matching.flatMap((line) => {
    const message = line && entry(line);
    const value = message?.text?.trim();
    return message?.role === 'user' && value && !WRAPPER.test(value) ? [value.slice(0, 500)] : [];
  }).slice(-5);
  if (!messages.length) throw new Error('The selected transcript has no readable user messages.');
  return messages;
}

// The repo folder a Codex rollout ran in; its first line (session_meta) says so.
// Codex starts sub-agents (the guardian that reviews risky commands) with session_meta source { subagent }.
function codexSubagent(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    return /"source":\{"subagent"|"thread_source":"guardian/.test(head);
  } finally {
    fs.closeSync(fd);
  }
}

function codexCwd(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head);
    return m ? JSON.parse(m[1]) : null;
  } finally {
    fs.closeSync(fd);
  }
}

// Newest Codex rollout file written since `since` (ms), in `root` when given. Newer Codex builds may keep history in SQLite only: then null.
export function findCodexTranscript(since, { home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), root } = {}) {
  const dir = path.join(home, 'sessions');
  let names;
  try {
    names = fs.readdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  let best = null;
  for (const n of names) {
    if (!String(n).endsWith('.jsonl')) continue;
    const f = path.join(dir, String(n));
    const t = fs.statSync(f).mtimeMs;
    if (t < since || (best && t <= best.t)) continue;
    if (codexSubagent(f)) continue; // Codex's own reviewer ("guardian") runs: not the user's session
    if (root) {
      const cwd = codexCwd(f);
      if (!cwd || gitRoot(cwd) !== root) continue;
    }
    best = { f, t };
  }
  return best?.f ?? null;
}

// Did the session end on a usage/rate limit? Looks only at the last message the agent produced
// (Claude Code) or the last error event (Codex), so a chat that merely mentions rate limits never matches.
const LIMIT =
  /(usage limit|limit reached|(hit|reached) your (usage |weekly |daily )?limit|rate[ _-]?limit|\b429\b|credit balance is too low|insufficient[ _]quota|quota exceeded|out of credits?)/i;

// tail: read only that many bytes from the end (a long session's transcript can be very large).
export function detectLimit(file, tail) {
  let text;
  try {
    if (tail) {
      const fd = fs.openSync(file, 'r');
      try {
        const { size } = fs.fstatSync(fd);
        const buf = Buffer.alloc(Math.min(size, tail));
        text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, size - buf.length));
      } finally {
        fs.closeSync(fd);
      }
    } else text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split('\n').filter((l) => l.trim()).slice(-40).reverse();
  for (const line of lines) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    // Codex: { type: 'event_msg', payload: { type: 'error', message } }
    if (e.type === 'event_msg' && e.payload?.type === 'error') {
      const m = String(e.payload.message ?? '');
      return LIMIT.test(m) ? m.slice(0, 200) : null;
    }
    if (e.type === 'assistant' && e.message && !e.isSidechain) {
      const t = partsText(e.message.content).trim();
      if (!t) continue; // tool-use only turn: keep looking back for the last text
      return LIMIT.test(t) && (e.isApiErrorMessage || t.length < 300) ? t.slice(0, 200) : null;
    }
    if (e.type === 'response_item' && e.payload?.type === 'message' && e.payload.role === 'assistant') return null;
  }
  return null;
}
