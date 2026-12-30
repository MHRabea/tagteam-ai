// Which agents `tagteam run` has open right now: one small file per process, removed when the agent exits.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from './store.js';

const dir = (root) => path.join(store.projectDir(root), 'running');

// A process number is reused after a restart, so a record from before the last boot is never alive.
function alive(r, now = Date.now()) {
  if (!Number.isSafeInteger(r?.pid) || r.pid <= 0 || Date.parse(r.started_at) < now - os.uptime() * 1000 - 5000) return false;
  try {
    process.kill(r.pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function records(root) {
  let names;
  try {
    names = fs.readdirSync(dir(root)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const f = path.join(dir(root), n);
    try {
      return [{ f, r: JSON.parse(fs.readFileSync(f, 'utf8')) }];
    } catch {
      return []; // just removed, or half gone
    }
  });
}

export const runningAgents = (root) => records(root).map((x) => x.r).filter((r) => alive(r));

// Returns the function that takes the record away again. The dashboard is a convenience: it never stops a session.
export function markRunning(root, { profile, agent, task }) {
  const f = path.join(dir(root), `${process.pid}.json`);
  try {
    for (const old of records(root)) if (!alive(old.r)) fs.rmSync(old.f, { force: true });
    store.writeJson(f, { pid: process.pid, profile, agent, ...(task ? { task } : {}), started_at: new Date().toISOString() });
  } catch {}
  return () => {
    try {
      fs.rmSync(f, { force: true });
    } catch {}
  };
}
