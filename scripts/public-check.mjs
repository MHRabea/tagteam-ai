// Run before anything goes public (a push, a release): `npm run public-check`. Exits 1 when something must be looked at.
// Never prints what it found, only where, so its own output is safe to share.
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
let failed = false;
const report = (ok, name, detail = '') => {
  if (ok === false) failed = true;
  console.log(`${ok === null ? 'SKIP' : ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

// 1. Secrets in the files and the whole history.
for (const [what, args] of [['history', ['git', '.']], ['staged files', ['git', '--staged', '.']]]) {
  const r = spawnSync('gitleaks', [...args, '--redact', '--no-banner', '--exit-code', '7'], { encoding: 'utf8' });
  report(r.error ? null : r.status === 0, `secrets in ${what}`, r.error ? 'gitleaks is not installed' : r.status ? 'run: gitleaks git --redact -v .' : '');
}

// 2. Private details of whoever runs this: email address, user name in paths.
const email = spawnSync('git', ['config', 'user.email'], { encoding: 'utf8' }).stdout.trim();
const user = os.userInfo().username;
const words = [email, `Users\\${user}`, `Users/${user}`, `home/${user}`].filter((w) => w.length > 6).map((w) => w.toLowerCase());
const files = git('ls-files', '--cached', '--others', '--exclude-standard', '--', ':!.codex').split('\n');
const hits = files.filter((f) => {
  try {
    const text = fs.readFileSync(f, 'utf8').toLowerCase();
    return words.some((w) => text.includes(w));
  } catch {
    return false;
  }
});
report(!hits.length, 'your email address or user folder in files', hits.join(', '));

// 3. The address your next commits will publish.
report(/@users\.noreply\.github\.com$/.test(email), 'commit email is a private GitHub one', /noreply/.test(email) ? '' : 'commits publish your real address (git config user.email)');

// 4. Known vulnerabilities in what users install.
const npm = process.platform === 'win32' ? ['cmd', ['/c', 'npm']] : ['npm', []];
const audit = spawnSync(npm[0], [...npm[1], 'audit', '--omit=dev'], { encoding: 'utf8' });
report(audit.status === 0, 'dependencies', audit.status ? 'run: npm audit' : '');

// 5. Nothing unexpected in the npm package.
const pack = spawnSync(npm[0], [...npm[1], 'pack', '--dry-run', '--json'], { encoding: 'utf8' });
try {
  const [p] = JSON.parse(pack.stdout);
  const odd = p.files.map((f) => f.path).filter((f) => !/^(src|templates)\/|^docs\/(user-guide|quick-start)\.md$|^(README(\.ar)?\.md|LICENSE|NOTICE|SECURITY\.md|package\.json)$/.test(f));
  report(!odd.length, `npm package (${p.files.length} files)`, odd.join(', '));
} catch {
  report(false, 'npm package', 'npm pack failed');
}

process.exit(failed ? 1 : 0);
