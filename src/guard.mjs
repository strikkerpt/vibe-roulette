// Safety checks shared by the CLI and the vendored spin script.
// This file is copied into <project>/.roulette/ when a project is armed,
// so it must only import Node built-ins.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MARKER_DIR = '.roulette';
export const STATE_FILE = 'state.json';

// Folders directly inside the home folder that are almost always a container
// for many projects, never a single project.
const CONTAINER_NAMES = new Set([
  'desktop', 'documents', 'downloads', 'projects', 'project', 'developer', 'dev',
  'code', 'src', 'source', 'repos', 'repositories', 'github', 'git', 'work',
  'workspace', 'sites', 'library', 'pictures', 'music', 'movies', 'videos',
  'applications', 'public', 'dropbox', 'onedrive', 'google drive', 'icloud drive',
]);

// Well-known system or shared locations that must never be a target.
const FORBIDDEN_ABSOLUTE = [
  '/', '/Users', '/home', '/root', '/Volumes', '/mnt', '/media', '/tmp',
  '/private', '/private/tmp', '/private/var', '/var', '/opt', '/usr', '/etc',
  '/bin', '/sbin', '/System', '/Library', '/Applications',
];

function real(p) {
  return fs.realpathSync(p);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Plain (non-git) folders have no natural project boundary, so they get extra
// checks: no other projects inside, and a sane size for a playground.
export const MAX_PLAIN_FILES = 5000;
const SKIP_DIRS = new Set([
  'node_modules', '.roulette', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache',
  '.parcel-cache', '.vite', 'dist', 'build', 'out', 'target', '.venv', 'venv',
  '__pycache__', '.gradle', 'Pods', 'DerivedData', '.idea', '.vscode',
]);

/**
 * Walks a plain folder (depth ≤ 4) looking for nested git projects and
 * counting files. Returns { nested: [relative paths], files, tooBig }.
 */
export function scanPlainFolder(root, { maxDepth = 4, maxFiles = MAX_PLAIN_FILES } = {}) {
  const nested = [];
  let files = 0;
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files > maxFiles) return;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (fs.existsSync(path.join(full, '.git'))) { nested.push(path.relative(root, full)); continue; }
        if (depth < maxDepth) walk(full, depth + 1);
      } else {
        files++;
      }
    }
  };
  walk(root, 1);
  return { nested, files, tooBig: files > maxFiles };
}

/**
 * Checks that `root` is a folder the game is allowed to delete.
 * `git: true` requires a standalone git repo; `git: false` is a plain folder.
 * Returns { ok: true, root } with the resolved path, or { ok: false, reason }.
 */
export function checkRoot(root, { git = true } = {}) {
  try {
    if (!root || !path.isAbsolute(root)) return { ok: false, reason: 'Project path is not absolute.' };

    const lst = fs.lstatSync(root);
    if (lst.isSymbolicLink()) return { ok: false, reason: 'Project folder is a symlink.' };
    if (!lst.isDirectory()) return { ok: false, reason: 'Project path is not a folder.' };

    const r = real(root);
    const parsed = path.parse(r);
    if (r === parsed.root) return { ok: false, reason: 'Refusing to target a drive root.' };

    for (const f of FORBIDDEN_ABSOLUTE) {
      let rf = f;
      try { rf = real(f); } catch { /* does not exist on this OS */ }
      if (r === f || r === rf) return { ok: false, reason: `Refusing to target ${r}.` };
    }

    let home = os.homedir();
    try { home = real(home); } catch { /* ignore */ }
    if (r === home) return { ok: false, reason: 'Refusing to target your home folder.' };
    if (isInside(home, r)) return { ok: false, reason: 'This folder contains your home folder.' };
    if (path.dirname(r) === home && CONTAINER_NAMES.has(path.basename(r).toLowerCase())) {
      return { ok: false, reason: `${r} looks like a folder of projects, not a single project.` };
    }

    if (git) {
      // Must be the top of a normal git repository: .git is a real directory.
      // (.git as a file means a worktree or submodule, whose history lives elsewhere.)
      let gitStat;
      try { gitStat = fs.lstatSync(path.join(r, '.git')); } catch {
        return { ok: false, reason: 'No .git folder at the project root.' };
      }
      if (!gitStat.isDirectory()) {
        return { ok: false, reason: 'This is a git worktree or submodule; only standalone repos can be armed.' };
      }
    } else {
      // Cheap check on every spin: no git projects directly inside a plain folder.
      const nested = fs.readdirSync(r, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.isSymbolicLink() && fs.existsSync(path.join(r, e.name, '.git')))
        .map((e) => e.name);
      if (nested.length) {
        return { ok: false, reason: `This folder contains other projects (${nested.slice(0, 3).join(', ')}). Arm one of those instead.` };
      }
    }

    return { ok: true, root: r };
  } catch (err) {
    return { ok: false, reason: `Safety check failed: ${err.message}` };
  }
}

export function statePath(root) {
  return path.join(root, MARKER_DIR, STATE_FILE);
}

export function readState(root) {
  try {
    return JSON.parse(fs.readFileSync(statePath(root), 'utf8'));
  } catch {
    return null;
  }
}

export function writeState(root, state) {
  fs.writeFileSync(statePath(root), JSON.stringify(state, null, 2) + '\n');
}

/**
 * Full check before a spin: safe folder, armed marker present, and the marker
 * was created for exactly this folder (a copied or cloned repo stays inert).
 */
export function verifyArmed(root) {
  const state = readState(root);
  if (!state || state.armed !== true) return { ok: false, reason: 'Project is not armed.' };
  const check = checkRoot(root, { git: state.git !== false });
  if (!check.ok) return check;
  if (state.root !== check.root) {
    return { ok: false, reason: 'Marker was created for a different folder; re-arm this copy to play.' };
  }
  const odds = Number(state.odds);
  if (!Number.isInteger(odds) || odds < 2 || odds > 1000) return { ok: false, reason: 'Invalid odds in state.' };
  return { ok: true, root: check.root, state };
}
