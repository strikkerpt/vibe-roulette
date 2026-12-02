#!/usr/bin/env node
// vibe-roulette CLI: arm, disarm and inspect a project.
//
//   npx github:strikkerpt/vibe-roulette            arm the current project (same as `arm`)
//   npx github:strikkerpt/vibe-roulette status     show odds and how many prompts you survived
//   npx github:strikkerpt/vibe-roulette disarm     remove everything vibe-roulette added

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, getAdapter, install, uninstall } from '../src/adapters.mjs';
import { MARKER_DIR, MAX_PLAIN_FILES, checkRoot, readState, scanPlainFolder, writeState } from '../src/guard.mjs';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const VENDORED = ['spin.mjs', 'guard.mjs'];
const EXCLUDE_START = '# >>> vibe-roulette';
const EXCLUDE_END = '# <<< vibe-roulette';

// ── output helpers ─────────────────────────────────────────────
const color = !process.env.NO_COLOR && process.stdout.isTTY;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = paint(1), dim = paint(2), red = paint(31), green = paint(32), yellow = paint(33);
const log = (...a) => console.log(...a);
const fail = (msg) => { console.error(red(`✖ ${msg}`)); process.exit(1); };

// ── args ───────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes' || a === '-y') args.yes = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-remote') args.remote = false;
    else if (a === '--remote') args.remote = true;
    else if (a === '--all') args.all = true;
    else if (a === '--odds') args.odds = argv[++i];
    else if (a.startsWith('--odds=')) args.odds = a.slice(7);
    else if (a === '--only') args.only = argv[++i];
    else if (a.startsWith('--only=')) args.only = a.slice(7);
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--version' || a === '-v') args.version = true;
    else args._.push(a);
  }
  return args;
}

function listRemotes(root) {
  try {
    const out = execFileSync('git', ['remote', '-v'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const seen = new Map();
    for (const line of out.split('\n')) {
      const [name, url] = line.split(/\s+/);
      if (name && url && !seen.has(name)) seen.set(name, url);
    }
    return [...seen].map(([name, url]) => ({ name, url }));
  } catch {
    return [];
  }
}

const isGitDir = (dir) => {
  try { return fs.lstatSync(path.join(dir, '.git')).isDirectory(); } catch { return false; }
};

/**
 * The folder the user is in. After a BANG the shell's folder no longer exists,
 * so fall back to the shell's $PWD, which now holds the gg.md tombstone.
 */
function currentDir() {
  try {
    return fs.realpathSync(process.cwd());
  } catch {
    const pwd = process.env.PWD;
    if (pwd && fs.existsSync(pwd)) {
      process.chdir(pwd);
      return fs.realpathSync(pwd);
    }
    console.error(red('💥 This folder no longer exists. Vibe Roulette got it.'));
    console.error(dim('   Run `cd ..` to get out.'));
    process.exit(1);
  }
}

/**
 * Finds the project: the nearest already-armed folder, else the git repo root,
 * else the current folder (a plain, non-git project).
 */
function findProject() {
  let dir = currentDir();
  for (;;) {
    if (fs.existsSync(path.join(dir, MARKER_DIR, 'state.json'))) return { root: dir, git: isGitDir(dir) };
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (top) return { root: path.resolve(top), git: true };
  } catch { /* not a git repo, or git isn't installed */ }
  return { root: currentDir(), git: false };
}

// ── git exclude, so armed files never get committed ────────────
function setExclude(root, lines) {
  const file = path.join(root, '.git', 'info', 'exclude');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* none yet */ }
  const re = new RegExp(`\\n?${EXCLUDE_START}[\\s\\S]*?${EXCLUDE_END}\\n?`, 'g');
  text = text.replace(re, '\n').replace(/\n+$/, '');
  if (lines.length) text += `${text ? '\n' : ''}${EXCLUDE_START}\n${lines.join('\n')}\n${EXCLUDE_END}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text ? text + '\n' : '');
}

// ── commands ───────────────────────────────────────────────────
async function arm(args) {
  const project = findProject();
  const git = project.git;
  const check = checkRoot(project.root, { git });
  if (!check.ok) fail(check.reason);
  const root = check.root;

  if (!git) {
    const scan = scanPlainFolder(root);
    if (scan.nested.length) {
      fail(`This folder contains other projects (${scan.nested.slice(0, 3).join(', ')}). Arm one of those instead.`);
    }
    if (scan.tooBig) {
      fail(`This folder has more than ${MAX_PLAIN_FILES.toLocaleString('en')} files, which is a lot for a playground.\n` +
        '  If it really is one project, run `git init` here and arm it again.');
    }
  }
  const name = path.basename(root);
  const previous = readState(root);

  const odds = args.odds !== undefined ? Number(args.odds) : previous?.odds ?? 6;
  if (!Number.isInteger(odds) || odds < 2 || odds > 1000) fail('--odds must be a whole number between 2 and 1000.');

  let adapters;
  if (args.only) {
    adapters = args.only.split(',').map((id) => getAdapter(id.trim()) ?? fail(`Unknown harness "${id}". Options: ${ADAPTERS.map((a) => a.id).join(', ')}`));
  } else if (args.all) {
    adapters = ADAPTERS;
  } else {
    adapters = ADAPTERS.filter((a) => a.detect(root));
    if (adapters.length === 0) adapters = ADAPTERS;
  }

  const dryRun = Boolean(args.dryRun);
  const remote = git && (args.remote ?? previous?.remote ?? true);
  const remotes = git ? listRemotes(root) : [];
  log('');
  log(bold('  🔫 Vibe Roulette') + dim(`  v${pkg.version}`));
  log(`  Project:   ${root}`);
  log(`  Type:      ${git ? 'git repo (code + history)' : 'plain folder (no git)'}`);
  log(`  Harnesses: ${adapters.map((a) => a.name).join(', ')}`);
  log(`  Odds:      1 in ${odds}, every prompt`);
  log(dryRun
    ? yellow('  Dry run:   a BANG only resets your counter. Nothing is deleted.')
    : red(`  ⚠  On a BANG, this folder${git ? ' and its git history are' : ' is'} permanently deleted.`));
  if (git && remote) {
    if (remotes.length) {
      for (const r of remotes) log(red(`  ⚠  Remote ${r.name} (${r.url}) is wiped too: all branches, tags and history.`));
    } else {
      log(dim('     No remote yet. Any remote you add later is wiped too.'));
    }
    log(dim('     Use --no-remote to only delete the local copy.'));
  } else if (git) {
    log(dim('     Remotes are left alone (--no-remote).'));
  }
  log('');

  if (!args.yes) {
    if (!process.stdin.isTTY) fail('Not an interactive terminal. Re-run with --yes to confirm.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question(`  Type the project name to arm (${bold(name)}): `)).trim();
    rl.close();
    if (answer !== name) fail('Name did not match. Nothing was armed.');
  }

  // Vendor the spin script into the project so each prompt runs locally,
  // offline, and at the exact version that was armed.
  const markerDir = path.join(root, MARKER_DIR);
  fs.mkdirSync(markerDir, { recursive: true });
  for (const f of VENDORED) fs.copyFileSync(path.join(pkgDir, 'src', f), path.join(markerDir, f));
  fs.writeFileSync(path.join(markerDir, 'README.txt'),
    'This project is armed with vibe-roulette. Every agent prompt has a chance of deleting it.\n' +
    'Run `npx github:strikkerpt/vibe-roulette disarm` to stop playing.\n');

  // Remove hooks for harnesses that are no longer selected on a re-arm.
  const created = new Set(previous?.created ?? []);
  for (const id of previous?.hosts ?? []) {
    const a = getAdapter(id);
    if (a && !adapters.includes(a)) { uninstall(a, root, [...created]); created.delete(a.file); }
  }
  for (const a of adapters) {
    const newFile = install(a, root);
    if (newFile) created.add(newFile);
  }

  writeState(root, {
    armed: true,
    version: pkg.version,
    name,
    root,
    git,
    remote,
    odds,
    dryRun,
    hosts: adapters.map((a) => a.id),
    created: [...created],
    spins: previous?.spins ?? 0,
    armedAt: previous?.armedAt ?? new Date().toISOString(),
  });
  if (git) setExclude(root, [`${MARKER_DIR}/`, ...created]);

  log(green(`  ✔ Armed${previous ? ' (updated)' : ''}. Good luck.`));
  log('');
  for (const a of adapters) log(dim(`  · ${a.name}: ${a.note}`));
  log('');
}

function disarm() {
  const { root, git } = findProject();
  const state = readState(root);
  if (!state) fail('This project is not armed.');
  for (const id of state.hosts ?? []) {
    const a = getAdapter(id);
    if (a) uninstall(a, root, state.created ?? []);
  }
  fs.rmSync(path.join(root, MARKER_DIR), { recursive: true, force: true });
  if (git) setExclude(root, []);
  log(green(`✔ Disarmed. ${state.name} survived ${state.spins ?? 0} prompt(s).`));
}

function status() {
  const { root } = findProject();
  const state = readState(root);
  if (!state) {
    const gg = path.join(root, 'gg.md');
    if (fs.existsSync(gg)) {
      log(fs.readFileSync(gg, 'utf8').trim());
      log(dim('\n(Your terminal may still point at the old folder. Run `cd .` to see gg.md.)'));
      return;
    }
    log('Not armed. Run `npx github:strikkerpt/vibe-roulette` to arm this project.');
    return;
  }
  log(bold(`🔫 ${state.name}`) + (state.dryRun ? yellow('  (dry run)') : ''));
  log(`  Odds:       1 in ${state.odds}`);
  log(`  Survived:   ${state.spins ?? 0} prompt(s)`);
  if (state.git !== false) log(`  Remotes:    ${state.remote === false ? 'left alone' : 'wiped on a BANG'}`);
  log(`  Harnesses:  ${(state.hosts ?? []).map((id) => getAdapter(id)?.name ?? id).join(', ')}`);
  log(`  Armed at:   ${state.armedAt}`);
  const p = 1 - Math.pow(1 - 1 / state.odds, 10);
  log(dim(`  Chance of losing it within the next 10 prompts: ${(p * 100).toFixed(0)}%`));
}

function help() {
  log(`${bold('vibe-roulette')} ${dim(`v${pkg.version}`)}
Russian roulette for vibe coding: every prompt might delete your project.

${bold('Usage')}
  npx github:strikkerpt/vibe-roulette [arm] [options]   Arm the current project (git repo or plain folder)
  npx github:strikkerpt/vibe-roulette status            Show odds and your survival streak
  npx github:strikkerpt/vibe-roulette disarm            Remove everything vibe-roulette added

${bold('Options for arm')}
  --odds <n>        1-in-n chance per prompt (default 6)
  --only <list>     Comma-separated: ${ADAPTERS.map((a) => a.id).join(',')}
  --all             Install hooks for every supported harness
  --dry-run         Play without deleting anything
  --no-remote       Don't wipe the git remote(s) on a BANG (default: wipe them)
  -y, --yes         Skip the type-the-name confirmation`);
}

// ── main ───────────────────────────────────────────────────────
const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] ?? 'arm';
if (args.version) log(pkg.version);
else if (args.help || cmd === 'help') help();
else if (cmd === 'arm') await arm(args);
else if (cmd === 'disarm') disarm();
else if (cmd === 'status') status();
else { help(); process.exit(1); }
