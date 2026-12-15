import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as store from './store.js';
import { scan, newer, fallbackStatus } from './inbox.js';

function probe(dir, dry) {
  try { fs.readdirSync(dir); } catch (e) { return { read: false, write: null, error: e.code }; }
  if (dry) return { read: true, write: null };
  const p = path.join(dir, '.probe-' + randomUUID());
  try {
    fs.writeFileSync(p, '', { flag: 'wx', mode: 0o600 });
    fs.unlinkSync(p);
    return { read: true, write: true };
  } catch (e) { return { read: true, write: false, error: e.code }; }
}

export function reportSync(root, opt) {
  const dry = opt['dry-run'];
  const inspect = dry || opt.status;
  const { moved, errors } = inspect ? { moved: 0, errors: [] } : store.synchronize(root);
  const { entries, errors: invalid } = scan(root);
  const task = process.env.TAGTEAM_TASK;
  const project = store.projectDir(root);
  let latest = store.localHandoff(root, false);
  if (task) {
    latest = null;
    for (const q of entries) if (q.handoff?.task_id === task && newer(q.handoff, latest)) latest = { ...q.handoff, queued: true };
    const dir = path.join(project, 'handoffs');
    if (fs.existsSync(dir)) for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
      const h = store.viewJson(path.join(dir, name), null);
      if (h?.task_id === task && newer(h, latest)) latest = h;
    }
  }
  const shared = store.readSharedHandoff(root);
  if (shared && shared.task_id === task && (!latest || shared.created_at > latest.created_at)) latest = shared;
  const info = {
    checkout: root, home: store.home(), access: probe(fs.existsSync(project) ? project : store.home(), dry),
    fallback: fallbackStatus(root), pending: entries.length, invalid: invalid.length, synchronized: moved,
    errors: [...new Set([...errors, ...invalid])],
    last_sync: store.viewJson(path.join(project, 'last-sync.json'), null),
    latest: latest ? { id: latest.id, source: latest.queued ? 'pending' : latest.shared ? 'shared' : 'default' } : null,
    mcp: {
      transport: 'stdio', node: process.execPath, entry: process.argv[1],
      command: ['tagteam', 'mcp', '--repo', root],
      host: 'Host registration and tool exposure are not observable from this CLI.',
    },
  };
  if (info.pending || info.errors.length || info.access.write === false) info.action = 'Open this checkout with authorized storage access. Retry tagteam sync. Inspect retained entries for conflicts or invalid data.';
  console.log(opt.json ? JSON.stringify(info) : JSON.stringify(info, null, 2));
  if (!inspect && info.errors.length) process.exitCode = 1;
}
