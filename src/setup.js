// `tagteam setup`: find the agents on this machine (or already used in this repo) and wire tagteam into each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INSTALLERS } from './install.js';
import { resolveCommand } from './launcher.js';
import { readConfig, buildProfile, saveProfile } from './profiles.js';

// Agents that `tagteam run` and `tagteam delegate` can start on the user's own login, so no key is needed.
// setup adds a profile for each one it finds, which saves the user the `tagteam profile add` step.
const LOGIN_PROFILES = { claude: 'Claude Code login', codex: 'Codex login (ChatGPT plan)' };

const onPathDefault = (name) => {
  try {
    resolveCommand(name);
    return true;
  } catch {
    return false;
  }
};

// For each agent: commands that mean it is installed, and files or folders (in the home folder or the repo)
// that mean it has been used. Gemini CLI and Antigravity share ~/.gemini, so each looks for its own files.
const SIGNS = {
  claude: { commands: ['claude'], home: ['.claude'], repo: ['.claude', 'CLAUDE.md'] },
  codex: { commands: ['codex'], home: ['.codex'], repo: [] },
  cursor: { commands: ['cursor', 'cursor-agent'], home: ['.cursor'], repo: ['.cursor'] },
  gemini: { commands: ['gemini'], home: ['.gemini/settings.json'], repo: ['.gemini', 'GEMINI.md'] },
  antigravity: { commands: ['agy', 'antigravity'], home: ['.gemini/antigravity'], repo: ['.agents'] },
  opencode: { commands: ['opencode'], home: ['.config/opencode'], repo: ['opencode.json'] },
  cline: { commands: ['cline'], home: ['.cline'], repo: ['.clinerules'] },
  aider: { commands: ['aider'], home: ['.aider.conf.yml'], repo: ['.aider.conf.yml'] },
};

// deps lets tests replace the machine-specific parts.
export function detectAgents(root, { onPath = onPathDefault, home = os.homedir() } = {}) {
  const found = [];
  for (const [agent, s] of Object.entries(SIGNS)) {
    const cmd = s.commands.find((c) => onPath(c));
    const homeHit = s.home.find((p) => fs.existsSync(path.join(home, p)));
    const repoHit = s.repo.find((p) => fs.existsSync(path.join(root, p)));
    const why = cmd ? `${cmd} on PATH` : repoHit ? `${repoHit} in this repo` : homeHit ? `~/${homeHit}` : null;
    if (why) found.push({ agent, why });
  }
  return found;
}

// agents: an explicit list (from --agent a,b), or null to use the detected ones. dryRun: report only.
export function setup(root, { agents = null, dryRun = false, ...deps } = {}) {
  const unknown = (agents ?? []).filter((a) => !INSTALLERS[a]);
  if (unknown.length) throw new Error(`Unknown agent(s): ${unknown.join(', ')}. Known: ${Object.keys(INSTALLERS).join(', ')}`);
  const targets = agents ? agents.map((agent) => ({ agent, why: 'asked for' })) : detectAgents(root, deps);
  const lines = [];
  if (!targets.length) {
    lines.push(`No agents found. Name them: tagteam setup --agent ${Object.keys(INSTALLERS).join(',')}`);
    return { installed: [], lines };
  }
  for (const { agent, why } of targets) {
    if (dryRun) {
      lines.push(`would set up ${agent} (${why})`);
      continue;
    }
    lines.push(`✓ ${agent} (${why})`, ...INSTALLERS[agent](root).map((l) => `    ${l}`));
  }
  const profiles = readConfig().profiles;
  for (const { agent } of targets) {
    if (!LOGIN_PROFILES[agent] || profiles[agent]) continue;
    if (dryRun) lines.push(`would add profile ${agent} (${LOGIN_PROFILES[agent]}, no key)`);
    else {
      saveProfile(agent, buildProfile(agent), null);
      lines.push(`✓ profile ${agent} (${LOGIN_PROFILES[agent]}, no key stored)`);
    }
  }
  const missed = Object.keys(INSTALLERS).filter((a) => !targets.some((t) => t.agent === a));
  if (missed.length && !agents) lines.push(`Not found here: ${missed.join(', ')}. Add one later with tagteam install <agent>.`);
  return { installed: dryRun ? [] : targets.map((t) => t.agent), lines };
}
