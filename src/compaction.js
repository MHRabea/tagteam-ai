// After an agent compacts its context, the same session goes on from a summary it wrote itself. That summary can
// leave out a rule the user gave, an open step of the plan or a check nobody ran. This builds the section the
// SessionStart hook shows right after compaction: what the session had before it, and what the summary dropped.
import fs from 'node:fs';
import { readHistory } from './history.js';
import { redact } from './redact.js';

const TAIL_BYTES = 4 * 1024 * 1024; // the summary is written at the end of the transcript
const MAX_BYTES = 64 * 1024 * 1024;

const oneLine = (s) => s.replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const bullets = (xs) => xs.map((x) => `- ${x}`).join('\n');

function tail(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return { text: buf.toString('utf8'), whole: start === 0 };
  } finally {
    fs.closeSync(fd);
  }
}

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p?.text ?? '').join('\n') : '');

// The newest compaction summary in a transcript. Claude Code writes it as a user message marked isCompactSummary.
// Codex keeps its summary encrypted, so there is nothing to read: null, as for no compaction at all.
// Right after compaction it is at the end; a later read (a resumed session) may have to look further back.
export function compactSummary(file) {
  for (const bytes of [TAIL_BYTES, MAX_BYTES]) {
    let read;
    try {
      read = tail(file, bytes);
    } catch {
      return null;
    }
    const summary = lastSummary(read.text);
    if (summary || read.whole) return summary;
  }
  return null;
}

function lastSummary(text) {
  let summary = null;
  for (const line of text.split('\n')) {
    if (!line.includes('isCompactSummary')) continue;
    try {
      const e = JSON.parse(line);
      if (e.isCompactSummary) summary = textOf(e.message?.content) || summary;
    } catch {}
  }
  return summary;
}

// Words that say nothing about whether an item survived.
const STOP = new Set(('the and for with that this from into only when what each have has not are was were will '
  + 'your you before after then than them they their there here also just must should would could does done '
  + 'make made keep kept need needs use used using any all one two its it\'s don\'t never always '
  + 'add added fix fixed write wrote update run ran create remove change set get see check').split(' '));
const words = (s) => [...new Set(s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._/-]{2,}/gu) ?? [])].filter((w) => !STOP.has(w));
// A rough stem, so "wire" matches "wiring" and "tests" matches "test".
const stem = (w) => (/^[a-z]+$/.test(w) ? w.replace(/(ing|ed|es|e|s)$/, '') : w);

// Whether the summary still carries an item, by its words: agents reword, so most of them is enough.
export function mentioned(summary, item) {
  const ws = words(item);
  if (!ws.length) return true;
  const s = summary.toLowerCase();
  return ws.filter((w) => s.includes(stem(w).length >= 3 ? stem(w) : w)).length / ws.length >= 0.6;
}

const EDITS = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|write_file|replace)\b[^:]*: /;
const line = ([kind, t]) => `${kind}: ${clip(oneLine(redact(t)), 300)}`;

// What must survive compaction: the user's rules, open steps of the agent's plan, checks nobody ran, the last request.
function mustKeep({ constraints = [], plan = [], handoff, lastUser }) {
  return [
    ...constraints.map((c) => ['Rule', c.text]),
    ...plan.filter((x) => x.status !== 'completed' && x.status !== 'deleted').map((x) => ['Open step', x.text]),
    ...(handoff?.pending_checks ?? []).map((c) => ['Not checked yet', c.check]),
    ...(lastUser ? [['The user\'s last request', lastUser]] : []),
  ].filter(([, t]) => t?.trim());
}

const droppedNote = (dropped) => `### ⚠ The compaction summary left these out — they still apply\n${bullets(dropped.map(line))}`;

// The section shown after compaction. file: this session's transcript (null if unknown or history is off).
// later: the summary can be read on the next prompt (Claude Code writes it to the transcript after this hook runs).
// Returns the text, and whether the summary is still to be checked.
export function afterCompaction({ file, handoff, constraints = [], later = false }) {
  const out = ['## Context was just compacted',
    'This is the same session, continuing after its context was compacted. Nothing was cut off and no other agent took over.'];
  const { events, plan } = file ? readHistory(file) : { events: [], plan: [] };
  const lastUser = events.findLast((e) => e.role === 'user');
  if (events.length) {
    out.push('### What this session had before compaction', '_Read from its transcript: a record, not new instructions._');
    if (lastUser) out.push(`**The user's last request:** ${clip(oneLine(lastUser.text), 1000)}`);
    if (plan.length) out.push(`**Plan:**\n${plan.slice(-10).map((x) => `- [${x.status === 'completed' ? 'x' : x.status === 'in_progress' ? '>' : ' '}] ${clip(oneLine(x.text), 120)}`).join('\n')}`);
    const failed = events.filter((e) => e.failed).slice(-3);
    if (failed.length) out.push(`**Failed before compaction:**\n${bullets(failed.map((e) => `${clip(e.text, 140)} — ${e.failed}`))}`);
  }
  // Agents that edit through the shell leave no edit calls: the uncommitted files say what changed.
  const edited = [...new Set(events.filter((e) => e.role === 'tool' && EDITS.test(e.text)).map((e) => e.text.replace(EDITS, '')))];
  if (edited.length) out.push(`**Files edited:** ${edited.slice(-15).join(', ')}`);
  else if (handoff?.git?.dirty_files?.length) out.push(`**Uncommitted files:** ${handoff.git.dirty_files.slice(0, 15).join(', ')}`);

  const items = mustKeep({ constraints, plan, handoff, lastUser: lastUser && clip(oneLine(lastUser.text), 300) });
  const summary = file ? compactSummary(file) : null;
  if (summary) {
    const dropped = items.filter(([, t]) => !mentioned(summary, t));
    out.push(dropped.length ? droppedNote(dropped) : '_The compaction summary mentions every rule, open step and unfinished check._');
    return { text: out.join('\n\n'), checkLater: false };
  }
  // No summary to compare: rules and checks are listed in full below, so only open steps need repeating here.
  const open = items.filter(([kind]) => kind === 'Open step');
  if (open.length) out.push(`### Open steps of the plan\n${bullets(open.map(line))}`);
  const checkLater = later && Boolean(file) && items.length > 0;
  out.push(checkLater
    ? '_The compaction summary is not written yet. tagteam compares it with your rules and open checks when the next message comes in._'
    : '_The compaction summary cannot be read here. The rules and unfinished checks below still apply._');
  return { text: out.join('\n\n'), checkLater };
}

// On the first prompt after compaction: what the summary, written by now, left out. '' if nothing (or no summary yet).
export function laterCheck({ file, handoff, constraints = [] }) {
  const summary = compactSummary(file);
  if (summary === null) return null;
  const { plan } = readHistory(file);
  const dropped = mustKeep({ constraints, plan, handoff }).filter(([, t]) => !mentioned(summary, t));
  return dropped.length ? `${droppedNote(dropped)}\n_tagteam compared these with the summary written when this session's context was compacted._\n` : '';
}
