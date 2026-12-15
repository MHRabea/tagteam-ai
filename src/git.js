import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trimEnd();
}

// null when git exits non-zero (no commits yet, unknown sha, not an ancestor, ...).
export function tryGit(cwd, ...args) {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

export function gitRoot(cwd) {
  const r = tryGit(cwd, 'rev-parse', '--show-toplevel');
  return r ? path.resolve(r) : null;
}

export const remoteUrl = (root) => tryGit(root, 'remote', 'get-url', 'origin');

// Parse `git status --porcelain=v1 -z`. Renames/copies carry an extra NUL field (the old path).
export function parseStatusZ(out) {
  const parts = out.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    files.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return files;
}

const UNTRACKED_MAX_FILES = 500;
const UNTRACKED_MAX_BYTES = 1024 * 1024;

// Untracked paths ("??" entries) from `git status --porcelain=v1 -z`.
export function untrackedFiles(out) {
  const parts = out.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.startsWith('??')) files.push(entry.slice(3));
    if (entry[0] === 'R' || entry[0] === 'C') i++;
  }
  return files;
}

export function gitState(root) {
  const head = tryGit(root, 'rev-parse', 'HEAD');
  const branch = tryGit(root, 'symbolic-ref', '--short', 'HEAD') ?? (head ? 'DETACHED' : null);
  const status = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all');
  const diffArgs = head ? ['diff', 'HEAD'] : ['diff'];
  const diff = tryGit(root, ...diffArgs) ?? '';
  const stat = tryGit(root, ...diffArgs, '--shortstat') ?? '';
  // `git diff` leaves out untracked files, so their contents are hashed too: an edit to a new, never-committed
  // file after the handoff counts as drift. Very large or very many files are hashed by size and mtime instead.
  const hash = createHash('sha1').update(diff).update('\0').update(status);
  untrackedFiles(status).forEach((f, i) => {
    hash.update('\0').update(f).update('\0');
    try {
      const abs = path.join(root, f);
      const st = fs.statSync(abs);
      if (!st.isFile()) return;
      if (i < UNTRACKED_MAX_FILES && st.size <= UNTRACKED_MAX_BYTES) hash.update(fs.readFileSync(abs));
      else hash.update(`${st.size}:${st.mtimeMs}`);
    } catch {}
  });
  const diff_hash = hash.digest('hex').slice(0, 16);
  return { branch, head, dirty_files: parseStatusZ(status), diff_stat: stat.trim(), diff_hash };
}

const SNAPSHOT_MAX_UNTRACKED_BYTES = 100 * 1024 * 1024;
const SECRET_FILES = ['.env*', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.kdbx', 'id_rsa*', 'id_ed25519*', '.npmrc', '.netrc', '.pypirc', '*credentials*.json', '*service-account*.json', 'secrets.*']
  .map((g) => `:(exclude,glob,icase)**/${g}`);

// A commit holding the uncommitted and untracked files, made without touching the user's index, branch or files, so
// the next agent cannot lose them. Nothing points at it, so it stays out of the history and git drops it after about
// two weeks. Ignored files and likely secret files are left out. null when there is nothing to copy or git refuses.
export function snapshot(root) {
  const head = tryGit(root, 'rev-parse', 'HEAD');
  if (!head) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tagteam-index-'));
  const index = path.join(tmp, 'index');
  const run = (...args) => execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'tagteam', GIT_AUTHOR_EMAIL: 'tagteam@localhost', GIT_COMMITTER_NAME: 'tagteam', GIT_COMMITTER_EMAIL: 'tagteam@localhost' },
  }).trim();
  try {
    const status = git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all');
    if (!status) return null;
    const bytes = untrackedFiles(status).reduce((n, f) => n + (fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.size ?? 0), 0);
    const real = path.resolve(root, git(root, 'rev-parse', '--git-path', 'index'));
    if (fs.existsSync(real)) fs.copyFileSync(real, index);
    run('add', bytes > SNAPSHOT_MAX_UNTRACKED_BYTES ? '-u' : '-A', '--', '.', ':(exclude).tagteam/inbox/**', ...SECRET_FILES);
    const tree = run('write-tree');
    if (tree === run('rev-parse', 'HEAD^{tree}')) return null;
    return run('commit-tree', tree, '-p', head, '-m', 'tagteam: uncommitted work at handoff');
  } catch {
    return null; // a safety net must never stop the save itself
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export const isAncestor = (root, sha) => tryGit(root, 'merge-base', '--is-ancestor', sha, 'HEAD') !== null;

export function commitsSince(root, sha) {
  const n = tryGit(root, 'rev-list', '--count', `${sha}..HEAD`);
  return n === null ? null : Number(n);
}

export function filesChangedSince(root, sha) {
  const out = tryGit(root, 'diff', '--name-only', sha, 'HEAD');
  return out === null ? null : out.split('\n').filter(Boolean);
}

// Files changed on this branch since it left <base> (three-dot: merge-base..HEAD), like a PR diff.
export function filesChangedInRange(root, base) {
  const out = tryGit(root, 'diff', '--name-only', `${base}...HEAD`);
  return out === null ? null : out.split('\n').filter(Boolean);
}
