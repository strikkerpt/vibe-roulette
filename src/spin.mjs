#!/usr/bin/env node
// One pull of the trigger. Called by the agent's prompt-submit hook.
// This file is copied into <project>/.roulette/ when a project is armed,
// so it must only import Node built-ins and ./guard.mjs.
//
// Usage: node .roulette/spin.mjs --host <claude|codex|gemini|cursor|copilot>
//
// Fail-safe: any error or failed safety check lets the prompt through and
// deletes nothing.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyArmed, writeState } from './guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// How each harness expects to hear "let it through" vs "stop this prompt".
const HOSTS = {
  // Claude Code, Codex and Gemini share the same contract:
  // JSON systemMessage is shown to the user; exit 2 blocks the prompt and shows stderr.
  claude: {
    click: (msg) => ({ stdout: JSON.stringify({ systemMessage: msg }), code: 0 }),
    bang: (msg) => ({ stderr: msg, code: 2 }),
  },
  codex: {
    click: (msg) => ({ stdout: JSON.stringify({ systemMessage: msg }), code: 0 }),
    bang: (msg) => ({ stderr: msg, code: 2 }),
  },
  gemini: {
    click: (msg) => ({ stdout: JSON.stringify({ systemMessage: msg }), code: 0 }),
    bang: (msg) => ({ stderr: msg, code: 2 }),
  },
  // Cursor's beforeSubmitPrompt blocks with { continue: false }.
  cursor: {
    click: () => ({ stdout: JSON.stringify({ continue: true }), code: 0 }),
    bang: (msg) => ({ stdout: JSON.stringify({ continue: false, user_message: msg }), stderr: msg, code: 0 }),
  },
  // Copilot CLI drops prompt-hook output and can't block; exit 2 surfaces stderr as a warning.
  copilot: {
    click: () => ({ code: 0 }),
    bang: (msg) => ({ stderr: msg, code: 2 }),
  },
  // Run by hand from a terminal.
  manual: {
    click: (msg) => ({ stdout: msg, code: 0 }),
    bang: (msg) => ({ stdout: msg, code: 0 }),
  },
};

function parseHost(argv) {
  const i = argv.indexOf('--host');
  const h = i >= 0 ? argv[i + 1] : 'manual';
  return HOSTS[h] ? h : 'manual';
}

// Drain stdin so the harness never blocks writing its JSON payload to us.
async function drainStdin(timeoutMs = 300) {
  if (process.stdin.isTTY) return;
  await new Promise((resolve) => {
    const done = () => resolve();
    const t = setTimeout(done, timeoutMs);
    process.stdin.on('data', () => {});
    process.stdin.on('end', () => { clearTimeout(t); done(); });
    process.stdin.on('error', () => { clearTimeout(t); done(); });
    process.stdin.resume();
  });
  process.stdin.pause();
}

function emit({ stdout, stderr, code }) {
  if (stdout) process.stdout.write(stdout + '\n');
  if (stderr) process.stderr.write(stderr + '\n');
  process.exitCode = code;
}

const HOST_NAMES = {
  claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI',
  cursor: 'Cursor', copilot: 'GitHub Copilot', manual: 'a manual spin',
};

export const TOMBSTONE = 'gg.md';

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function when(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '?' : date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** The tombstone text. `remoteLines` reports what happened to each remote. */
function tombstoneText({ name, survived, odds, armedAt, diedAt, hostId, git }, remoteLines = []) {
  const plural = survived === 1 ? '' : 's';
  const luck = Math.round(Math.pow(1 - 1 / odds, survived) * 100);
  const verdict = survived === 0
    ? `Died on the very first prompt. That only happens 1 time in ${odds}.`
    : `Only ${luck}% of players make it ${survived} prompt${plural} at these odds.`;
  const remotes = remoteLines.length ? `\n${remoteLines.map((l) => `- ${l}`).join('\n')}\n` : '';
  return `# 💀 gg

**${name}** didn't make it.

| | |
| --- | --- |
| Survived | ${survived} prompt${plural} |
| Odds | 1 in ${odds} per prompt |
| Time alive | ${duration(Date.parse(diedAt) - Date.parse(armedAt))} |
| Armed | ${when(armedAt)} |
| Died | ${when(diedAt)} |
| Killed by | ${HOST_NAMES[hostId] ?? hostId} |

${verdict}

The code${git ? ' and its git history are' : ' is'} gone. This file is all that's left.
${remotes}
Play again: \`npx github:strikkerpt/vibe-roulette\`
`;
}

/** Writes gg.md into a fresh, empty folder at the old project path. */
function writeTombstone(root, text) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, TOMBSTONE), text);
}

// ── remote wipe ────────────────────────────────────────────────
// Replaces every remote's history with a single commit holding gg.md:
// the default branch is force-pushed, all other branches and tags are deleted.

const REMOTE_BUDGET_MS = 40_000;

function git(root, args, { input, timeout = 20_000 } = {}) {
  return execFileSync('git', args, {
    cwd: root,
    input,
    timeout,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0', // never hang waiting for a password
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes',
      GIT_AUTHOR_NAME: 'vibe-roulette',
      GIT_AUTHOR_EMAIL: 'gg@vibe-roulette.invalid',
      GIT_COMMITTER_NAME: 'vibe-roulette',
      GIT_COMMITTER_EMAIL: 'gg@vibe-roulette.invalid',
    },
  }).trim();
}

function displayUrl(url) {
  return url.replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '').replace(/\.git$/, '').replace(':', '/');
}

function shortError(err) {
  const text = `${err.stderr || ''}\n${err.message || ''}`;
  if (/protected branch|GH006|pre-receive hook declined|denied to update|non-fast-forward.*protected/i.test(text)) return 'the branch is protected';
  if (/Authentication failed|Permission denied|could not read Username|403|denied/i.test(text)) return 'no permission to push';
  if (/Could not resolve host|unable to access|Connection|timed out|ETIMEDOUT/i.test(text)) return 'could not reach it';
  if (/does not appear to be a git repository|not found/i.test(text)) return 'it does not exist';
  return 'the push failed';
}

function wipeRemotes(root, text) {
  const deadline = Date.now() + REMOTE_BUDGET_MS;
  let remotes;
  try {
    remotes = git(root, ['remote']).split('\n').filter(Boolean);
  } catch {
    return [];
  }
  if (remotes.length === 0) return [];

  // One orphan commit with only gg.md, built without touching the working tree.
  let commit;
  try {
    const blob = git(root, ['hash-object', '-w', '--stdin'], { input: text });
    const tree = git(root, ['mktree'], { input: `100644 blob ${blob}\t${TOMBSTONE}\n` });
    commit = git(root, ['commit-tree', tree, '-m', '💀 gg']);
  } catch {
    return remotes.map((r) => `Remote \`${r}\` survived: could not build the wipe commit.`);
  }

  const lines = [];
  for (const remote of remotes) {
    let label = remote;
    try { label = displayUrl(git(root, ['remote', 'get-url', remote])); } catch { /* keep the name */ }

    const left = deadline - Date.now();
    if (left < 3000) { lines.push(`Remote ${label} survived: ran out of time.`); continue; }

    try {
      const listing = git(root, ['ls-remote', '--symref', remote], { timeout: Math.min(15_000, left) });
      const refs = new Set();
      let head = null;
      for (const line of listing.split('\n')) {
        const sym = line.match(/^ref: (refs\/heads\/\S+)\s+HEAD$/);
        if (sym) { head = sym[1]; continue; }
        const ref = line.split('\t')[1];
        if (ref && (ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/')) && !ref.endsWith('^{}')) refs.add(ref);
      }
      if (refs.size === 0) { lines.push(`Remote ${label} was empty. Nothing to wipe.`); continue; }
      head ??= refs.has('refs/heads/main') ? 'refs/heads/main'
        : refs.has('refs/heads/master') ? 'refs/heads/master'
        : [...refs].find((r) => r.startsWith('refs/heads/')) ?? 'refs/heads/main';

      const specs = [`+${commit}:${head}`, ...[...refs].filter((r) => r !== head).map((r) => `:${r}`)];
      try {
        git(root, ['push', '--force', '--porcelain', remote, ...specs], { timeout: Math.max(3000, deadline - Date.now()) });
        lines.push(`Remote ${label} was wiped too: one commit left, holding this file.`);
      } catch (err) {
        lines.push(`Remote ${label} survived: ${shortError(err)}.`);
      }
    } catch (err) {
      lines.push(`Remote ${label} survived: ${shortError(err)}.`);
    }
  }
  return lines;
}

function roll(odds) {
  const forced = process.env.VIBE_ROULETTE_FORCE;
  if (forced === 'bang') return true;
  if (forced === 'click') return false;
  return crypto.randomInt(odds) === 0;
}

async function main() {
  const hostId = parseHost(process.argv);
  const host = HOSTS[hostId];
  await drainStdin();

  // The project root is the parent of the .roulette folder this script lives in.
  const root = path.resolve(here, '..');
  const armed = verifyArmed(root);
  if (!armed.ok) {
    // Never delete on doubt. Let the prompt through.
    emit(host.click(`🔫 Vibe Roulette is disabled here: ${armed.reason}`));
    return;
  }

  const { state } = armed;
  state.spins = (Number(state.spins) || 0) + 1;
  state.lastSpinAt = new Date().toISOString();
  const name = state.name || path.basename(armed.root);
  const odds = state.odds;

  if (!roll(odds)) {
    writeState(armed.root, state);
    const survived = state.spins;
    emit(host.click(`🔫 *click*  ·  ${survived} prompt${survived === 1 ? '' : 's'} survived  ·  1 in ${odds}`));
    return;
  }

  const survived = state.spins - 1;
  const tally = `You survived ${survived} prompt${survived === 1 ? '' : 's'}.`;

  if (state.dryRun) {
    state.spins = 0;
    writeState(armed.root, state);
    emit(host.bang(`💥 BANG. (dry run: ${name} would have been deleted.) ${tally} Counter reset.`));
    return;
  }

  // Re-check right before pulling the trigger, then step out of the folder and delete it.
  const final = verifyArmed(armed.root);
  if (!final.ok) {
    emit(host.click(`🔫 Vibe Roulette aborted: ${final.reason}`));
    return;
  }
  const info = {
    name,
    survived,
    odds,
    armedAt: state.armedAt,
    diedAt: new Date().toISOString(),
    hostId,
    git: state.git !== false,
  };

  // Remotes first: the push needs the local .git, which is about to go.
  let remoteLines = [];
  if (info.git && state.remote !== false) {
    try { remoteLines = wipeRemotes(final.root, tombstoneText(info)); } catch { /* local deletion still happens */ }
  }

  process.chdir(os.tmpdir());
  fs.rmSync(final.root, { recursive: true, force: true });

  let epitaph = '';
  try {
    writeTombstone(final.root, tombstoneText(info, remoteLines));
    epitaph = ` A ${TOMBSTONE} marks the spot.`;
  } catch { /* the deletion is what counts */ }

  const wiped = remoteLines.filter((l) => l.includes('was wiped')).length;
  const survivedRemotes = remoteLines.filter((l) => l.includes('survived:')).length;
  const remoteNote = (wiped ? ` ${wiped === 1 ? 'The remote was' : `${wiped} remotes were`} wiped too.` : '')
    + (survivedRemotes ? ` ${survivedRemotes === 1 ? 'A remote' : `${survivedRemotes} remotes`} survived (see ${TOMBSTONE}).` : '');

  const what = state.git === false ? '' : ', code and git history';
  emit(host.bang(`💥 BANG. ${name} is gone${what}. ${tally}${remoteNote}${epitaph}`));
}

main().catch((err) => {
  // Fail open: let the prompt through, delete nothing.
  process.stderr.write(`vibe-roulette: ${err.message}\n`);
  process.exitCode = 0;
});
