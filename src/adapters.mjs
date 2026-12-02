// One adapter per agent harness: where its project-level hook config lives
// and the hook entry that calls the vendored spin script.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';


function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Could not parse ${file}: ${err.message}`);
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

// Our hook entries are the ones that run .roulette/spin.mjs (either slash style).
function isOurs(entry) {
  return /\.roulette[\\/]+spin\.mjs/.test(JSON.stringify(entry));
}

function onPath(bin) {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  return (process.env.PATH || '').split(path.delimiter).some((dir) =>
    exts.some((ext) => {
      try { fs.accessSync(path.join(dir, bin + ext), fs.constants.X_OK); return true; } catch { return false; }
    }),
  );
}

function exists(p) {
  return fs.existsSync(p);
}

/**
 * Adds `entry` to config.hooks[event] in a JSON file, creating it if needed.
 * Returns true if the file was newly created.
 */
function addHook(file, event, entry, base = {}) {
  const existing = readJson(file);
  const created = existing === null;
  const data = existing ?? { ...base };
  data.hooks ??= {};
  const list = Array.isArray(data.hooks[event]) ? data.hooks[event] : [];
  data.hooks[event] = [...list.filter((e) => !isOurs(e)), entry];
  writeJson(file, data);
  return created;
}

/**
 * Removes our entries from a JSON hook file. Deletes the file if we created it
 * and nothing else is left in it.
 */
function removeHook(file, event, createdByUs) {
  const data = readJson(file);
  if (!data) return;
  if (data.hooks && Array.isArray(data.hooks[event])) {
    data.hooks[event] = data.hooks[event].filter((e) => !isOurs(e));
    if (data.hooks[event].length === 0) delete data.hooks[event];
    if (Object.keys(data.hooks).length === 0) delete data.hooks;
  }
  const leftover = Object.keys(data).filter((k) => k !== 'version');
  if (createdByUs && leftover.length === 0) {
    fs.rmSync(file, { force: true });
    removeEmptyDirs(path.dirname(file));
  } else {
    writeJson(file, data);
  }
}

function removeEmptyDirs(dir) {
  try {
    while (fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    }
  } catch { /* stop at the first non-empty or missing folder */ }
}

const home = os.homedir();

// Absolute path to the vendored script, quoted for POSIX shells and PowerShell.
// Used where a harness gives no project-dir variable and git may not exist.
const spinPath = (root) => path.join(root, '.roulette', 'spin.mjs');
const shQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s) => `'${s.replace(/'/g, "''")}'`;

export const ADAPTERS = [
  {
    id: 'claude',
    name: 'Claude Code',
    // settings.local.json is personal and git-ignored by Claude Code.
    file: '.claude/settings.local.json',
    event: 'UserPromptSubmit',
    detect: (root) => exists(path.join(root, '.claude')) || exists(path.join(home, '.claude')) || onPath('claude'),
    entry: () => ({
      hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.roulette/spin.mjs" --host claude', timeout: 60 }],
    }),
    note: 'Restart any open Claude Code session in this project.',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    file: '.github/hooks/vibe-roulette.json',
    event: 'userPromptSubmitted',
    base: { version: 1 },
    detect: (root) => exists(path.join(home, '.copilot')) || onPath('copilot') || exists(path.join(root, '.github', 'hooks')),
    entry: (root) => ({
      type: 'command',
      bash: `node ${shQuote(spinPath(root))} --host copilot`,
      powershell: `node ${psQuote(spinPath(root))} --host copilot`,
      timeoutSec: 60,
    }),
    note: "Copilot can't block a prompt, so after a BANG the agent may still reply. The project is deleted anyway.",
  },
  {
    id: 'cursor',
    name: 'Cursor',
    file: '.cursor/hooks.json',
    event: 'beforeSubmitPrompt',
    base: { version: 1 },
    detect: (root) => exists(path.join(root, '.cursor')) || exists(path.join(home, '.cursor')) || onPath('cursor'),
    entry: () => ({ command: 'node .roulette/spin.mjs --host cursor' }),
    note: 'Restart Cursor if hooks do not fire (Settings → Hooks shows what loaded).',
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    file: '.codex/hooks.json',
    event: 'UserPromptSubmit',
    detect: (root) => exists(path.join(root, '.codex')) || exists(path.join(home, '.codex')) || onPath('codex'),
    entry: (root) => ({
      hooks: [{ type: 'command', command: `node ${shQuote(spinPath(root))} --host codex`, timeout: 60 }],
    }),
    note: 'Trust the project and approve the hook with /hooks the first time.',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    file: '.gemini/settings.json',
    event: 'BeforeAgent',
    detect: (root) => exists(path.join(root, '.gemini')) || exists(path.join(home, '.gemini')) || onPath('gemini'),
    entry: () => ({
      matcher: '*',
      hooks: [{
        name: 'vibe-roulette',
        type: 'command',
        command: 'node "$GEMINI_PROJECT_DIR/.roulette/spin.mjs" --host gemini',
        timeout: 60000,
      }],
    }),
    note: 'Gemini asks you to trust new project hooks the first time.',
  },
];

export function getAdapter(id) {
  return ADAPTERS.find((a) => a.id === id);
}

/** Installs an adapter. Returns the relative path if the file was newly created, else null. */
export function install(adapter, root) {
  const file = path.join(root, adapter.file);
  const created = addHook(file, adapter.event, adapter.entry(root), adapter.base);
  return created ? adapter.file : null;
}

export function uninstall(adapter, root, createdFiles = []) {
  const file = path.join(root, adapter.file);
  removeHook(file, adapter.event, createdFiles.includes(adapter.file));
}
