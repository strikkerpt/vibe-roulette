import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'vibe-roulette.mjs');

// Each test gets its own fake HOME so nothing real is ever touched.
function sandbox() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vr-home-')));
  const project = path.join(home, 'sandbox', 'my-app');
  fs.mkdirSync(project, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: project });
  fs.writeFileSync(path.join(project, 'index.js'), 'console.log("hi")\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' };
  return { home, project, env };
}

function cli(args, { cwd, env }) {
  return spawnSync('node', [CLI, ...args], { cwd, env, encoding: 'utf8' });
}

// After a BANG only a fresh folder with gg.md should remain.
function assertTombstone(project) {
  assert.deepEqual(fs.readdirSync(project), ['gg.md']);
  return fs.readFileSync(path.join(project, 'gg.md'), 'utf8');
}

function spin(project, host, env, force) {
  return spawnSync('node', [path.join(project, '.roulette', 'spin.mjs'), '--host', host], {
    cwd: project,
    env: { ...env, ...(force ? { VIBE_ROULETTE_FORCE: force } : {}) },
    input: JSON.stringify({ prompt: 'make it pop', cwd: project }),
    encoding: 'utf8',
  });
}

// A plain (non-git) playground folder.
function plainSandbox() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vr-home-')));
  const project = path.join(home, 'sandbox', 'playground');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'sketch.js'), 'draw()\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' };
  return { home, project, env };
}

test('arms a plain folder without git, and BANG deletes only it', () => {
  const { home, project, env } = plainSandbox();
  const neighbour = path.join(home, 'sandbox', 'other');
  fs.mkdirSync(neighbour);
  fs.writeFileSync(path.join(neighbour, 'keep.txt'), 'safe');

  const r = cli(['--yes', '--only', 'claude'], { cwd: project, env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plain folder/);
  const state = JSON.parse(fs.readFileSync(path.join(project, '.roulette/state.json'), 'utf8'));
  assert.equal(state.git, false);

  const b = spin(project, 'claude', env, 'bang');
  assert.equal(b.status, 2);
  assert.doesNotMatch(b.stderr, /git history/);
  const gg = assertTombstone(project);
  assert.match(gg, /The code is gone/);
  assert.equal(fs.readFileSync(path.join(neighbour, 'keep.txt'), 'utf8'), 'safe');
});

test('refuses a plain folder that contains other git projects', () => {
  const { project, env } = plainSandbox();
  fs.mkdirSync(path.join(project, 'apps', 'site'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: path.join(project, 'apps', 'site') });
  const r = cli(['--yes'], { cwd: project, env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /other projects/);
});

test('refuses a huge plain folder and suggests git init', () => {
  const { project, env } = plainSandbox();
  const big = path.join(project, 'assets');
  fs.mkdirSync(big);
  for (let i = 0; i < 5001; i++) fs.writeFileSync(path.join(big, `${i}.txt`), '');
  // node_modules does not count
  fs.mkdirSync(path.join(project, 'node_modules'));
  const r = cli(['--yes'], { cwd: project, env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git init/);
});

test('plain folder goes inert if a git project appears inside it later', () => {
  const { project, env } = plainSandbox();
  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  fs.mkdirSync(path.join(project, 'cloned'));
  execFileSync('git', ['init', '-q'], { cwd: path.join(project, 'cloned') });
  const r = spin(project, 'claude', env, 'bang');
  assert.equal(r.status, 0);
  assert.ok(fs.existsSync(path.join(project, 'sketch.js')));
});

test('status and disarm work from a subfolder of a plain project', () => {
  const { project, env } = plainSandbox();
  cli(['--yes', '--all'], { cwd: project, env });
  const sub = path.join(project, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  assert.match(cli(['status'], { cwd: sub, env }).stdout, /playground/);
  assert.equal(cli(['disarm'], { cwd: sub, env }).status, 0);
  assert.equal(fs.existsSync(path.join(project, '.roulette')), false);
  assert.equal(fs.existsSync(path.join(project, '.claude')), false);
});

test('codex and copilot hooks run from any folder, even with spaces in the path', () => {
  const { home, env } = plainSandbox();
  const project = path.join(home, "my 'weird' app");
  fs.mkdirSync(project);
  cli(['--yes', '--only', 'codex,copilot'], { cwd: project, env });
  const codexCmd = JSON.parse(fs.readFileSync(path.join(project, '.codex/hooks.json'), 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command;
  const copilotCmd = JSON.parse(fs.readFileSync(path.join(project, '.github/hooks/vibe-roulette.json'), 'utf8')).hooks.userPromptSubmitted[0].bash;
  for (const cmd of [codexCmd, copilotCmd]) {
    const r = spawnSync('sh', ['-c', cmd], { cwd: os.tmpdir(), env: { ...env, VIBE_ROULETTE_FORCE: 'click' }, input: '{}', encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  const state = JSON.parse(fs.readFileSync(path.join(project, '.roulette/state.json'), 'utf8'));
  assert.equal(state.spins, 2);
});

test('refuses to arm the home folder', () => {
  const { home, env } = sandbox();
  execFileSync('git', ['init', '-q'], { cwd: home });
  const r = cli(['--yes'], { cwd: home, env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /home folder/);
});

test('refuses a container folder like ~/Projects', () => {
  const { home, env } = sandbox();
  const projects = path.join(home, 'Projects');
  fs.mkdirSync(projects);
  execFileSync('git', ['init', '-q'], { cwd: projects });
  const r = cli(['--yes'], { cwd: projects, env });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /folder of projects/);
});

test('arm writes hooks for every harness and hides them from git', () => {
  const { project, env } = sandbox();
  const r = cli(['--yes', '--all'], { cwd: project, env });
  assert.equal(r.status, 0, r.stderr);
  for (const f of ['.roulette/spin.mjs', '.roulette/guard.mjs', '.roulette/state.json',
    '.claude/settings.local.json', '.github/hooks/vibe-roulette.json', '.cursor/hooks.json',
    '.codex/hooks.json', '.gemini/settings.json']) {
    assert.ok(fs.existsSync(path.join(project, f)), `missing ${f}`);
  }
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' });
  assert.equal(status.trim(), '?? index.js');
});

test('click: survives, counts, and speaks each harness format', () => {
  const { project, env } = sandbox();
  cli(['--yes', '--all'], { cwd: project, env });

  const claude = spin(project, 'claude', env, 'click');
  assert.equal(claude.status, 0);
  assert.match(JSON.parse(claude.stdout).systemMessage, /click/);

  const cursor = spin(project, 'cursor', env, 'click');
  assert.deepEqual(JSON.parse(cursor.stdout), { continue: true });

  const copilot = spin(project, 'copilot', env, 'click');
  assert.equal(copilot.status, 0);

  const state = JSON.parse(fs.readFileSync(path.join(project, '.roulette/state.json'), 'utf8'));
  assert.equal(state.spins, 3);
  assert.ok(fs.existsSync(path.join(project, 'index.js')));
});

test('dry run: BANG deletes nothing and resets the counter', () => {
  const { project, env } = sandbox();
  cli(['--yes', '--dry-run', '--only', 'claude'], { cwd: project, env });
  spin(project, 'claude', env, 'click');
  const r = spin(project, 'claude', env, 'bang');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /dry run/);
  assert.ok(fs.existsSync(path.join(project, 'index.js')));
  const state = JSON.parse(fs.readFileSync(path.join(project, '.roulette/state.json'), 'utf8'));
  assert.equal(state.spins, 0);
});

test('BANG deletes the project and its git history, and nothing else', () => {
  const { home, project, env } = sandbox();
  const neighbour = path.join(home, 'sandbox', 'other-app');
  fs.mkdirSync(neighbour);
  fs.writeFileSync(path.join(neighbour, 'keep.txt'), 'safe');

  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  spin(project, 'claude', env, 'click');
  spin(project, 'claude', env, 'click');
  const r = spin(project, 'claude', env, 'bang');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /BANG/);
  assert.match(r.stderr, /gg\.md/);
  const gg = assertTombstone(project);
  assert.match(gg, /\*\*my-app\*\* didn't make it/);
  assert.match(gg, /Survived \| 2 prompts/);
  assert.match(gg, /Only 69% of players/);
  assert.match(gg, /Killed by \| Claude Code/);
  assert.match(gg, /git history are gone/);
  assert.equal(fs.readFileSync(path.join(neighbour, 'keep.txt'), 'utf8'), 'safe');
});

test('cursor BANG blocks with continue:false', () => {
  const { project, env } = sandbox();
  cli(['--yes', '--only', 'cursor'], { cwd: project, env });
  const r = spin(project, 'cursor', env, 'bang');
  assert.equal(JSON.parse(r.stdout).continue, false);
  assert.match(assertTombstone(project), /Died on the very first prompt/);
});

test('a copied project stays inert (marker belongs to the original folder)', () => {
  const { home, project, env } = sandbox();
  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  const copy = path.join(home, 'sandbox', 'copy-of-app');
  fs.cpSync(project, copy, { recursive: true });
  const r = spin(copy, 'claude', env, 'bang');
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /disabled/);
  assert.ok(fs.existsSync(path.join(copy, 'index.js')));
});

test('status shows the tombstone after a BANG', () => {
  const { project, env } = sandbox();
  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  spin(project, 'claude', env, 'bang');
  const r = cli(['status'], { cwd: project, env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gg/);
  assert.match(r.stdout, /didn't make it/);
});

test('status from a deleted folder does not crash', () => {
  const { home, env } = sandbox();
  const gone = path.join(home, 'sandbox', 'gone');
  // Start node in a folder, delete it from inside, then run status with a stale cwd.
  const script = `
    const fs = require('fs');
    fs.mkdirSync(${JSON.stringify(gone)});
    process.chdir(${JSON.stringify(gone)});
    fs.rmSync(${JSON.stringify(gone)}, { recursive: true });
    const r = require('child_process').spawnSync(process.execPath, [${JSON.stringify(CLI)}, 'status'], { encoding: 'utf8', env: { ...process.env, PWD: ${JSON.stringify(gone)} } });
    process.stdout.write(JSON.stringify({ status: r.status, stderr: r.stderr, error: r.error && r.error.code }));
  `;
  const out = spawnSync('node', ['-e', script], { env, encoding: 'utf8' });
  const res = JSON.parse(out.stdout);
  if (res.error) return; // this OS refuses to spawn from a deleted folder at all; nothing to crash
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no longer exists/);
  assert.doesNotMatch(res.stderr, /ENOENT/);
});

// A git project with a pushed history: main, a feature branch and a tag.
function remoteSandbox() {
  const box = sandbox();
  const env = {
    ...box.env,
    GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const bare = path.join(box.home, 'remotes', 'my-app.git');
  fs.mkdirSync(bare, { recursive: true });
  const run = (args, cwd = box.project) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
  run(['init', '--bare', '-q', '-b', 'main'], bare);
  run(['checkout', '-q', '-b', 'main']);
  run(['add', '.']);
  run(['commit', '-q', '-m', 'first']);
  run(['commit', '-q', '--allow-empty', '-m', 'second']);
  run(['tag', 'v1']);
  run(['branch', 'feature']);
  run(['remote', 'add', 'origin', bare]);
  run(['push', '-q', 'origin', 'main', 'feature', '--tags']);
  return { ...box, env, bare };
}

const remoteRefs = (bare) => execFileSync('git', ['for-each-ref', '--format=%(refname)'], { cwd: bare, encoding: 'utf8' }).trim().split('\n').filter(Boolean);

test('BANG wipes the remote: one commit with gg.md, other branches and tags gone', () => {
  const { project, env, bare } = remoteSandbox();
  const armed = cli(['--yes', '--only', 'claude'], { cwd: project, env });
  assert.match(armed.stdout, /wiped too/);

  const r = spin(project, 'claude', env, 'bang');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /remote was wiped too/);

  assert.deepEqual(remoteRefs(bare), ['refs/heads/main']);
  const log = execFileSync('git', ['log', '--format=%an|%s', 'main'], { cwd: bare, encoding: 'utf8' }).trim();
  assert.equal(log, 'vibe-roulette|💀 gg');
  const files = execFileSync('git', ['ls-tree', '--name-only', 'main'], { cwd: bare, encoding: 'utf8' }).trim();
  assert.equal(files, 'gg.md');

  assert.match(assertTombstone(project), /remotes\/my-app was wiped too/);
});

test('--no-remote leaves the remote untouched', () => {
  const { project, env, bare } = remoteSandbox();
  cli(['--yes', '--only', 'claude', '--no-remote'], { cwd: project, env });
  spin(project, 'claude', env, 'bang');
  assert.deepEqual(remoteRefs(bare).sort(), ['refs/heads/feature', 'refs/heads/main', 'refs/tags/v1']);
  assertTombstone(project);
});

test('an unreachable remote survives, but the local project still dies', () => {
  const { home, project, env } = remoteSandbox();
  execFileSync('git', ['remote', 'set-url', 'origin', path.join(home, 'nowhere.git')], { cwd: project });
  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  const r = spin(project, 'claude', env, 'bang');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /remote survived/i);
  assert.match(assertTombstone(project), /survived: it does not exist/);
});

test('a remote added after arming is wiped too', () => {
  const { project, env, bare } = remoteSandbox();
  execFileSync('git', ['remote', 'remove', 'origin'], { cwd: project });
  cli(['--yes', '--only', 'claude'], { cwd: project, env });
  execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: project });
  spin(project, 'claude', env, 'bang');
  assert.deepEqual(remoteRefs(bare), ['refs/heads/main']);
});

test('dry run never touches the remote', () => {
  const { project, env, bare } = remoteSandbox();
  cli(['--yes', '--only', 'claude', '--dry-run'], { cwd: project, env });
  spin(project, 'claude', env, 'bang');
  assert.equal(remoteRefs(bare).length, 3);
});

test('disarm removes our hooks but keeps the user\'s own settings', () => {
  const { project, env } = sandbox();
  fs.mkdirSync(path.join(project, '.cursor'));
  const own = { version: 1, hooks: { afterFileEdit: [{ command: './format.sh' }] } };
  fs.writeFileSync(path.join(project, '.cursor/hooks.json'), JSON.stringify(own));

  cli(['--yes', '--all'], { cwd: project, env });
  const r = cli(['disarm'], { cwd: project, env });
  assert.equal(r.status, 0, r.stderr);

  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, '.cursor/hooks.json'), 'utf8')), own);
  for (const f of ['.roulette', '.claude', '.github', '.codex', '.gemini']) {
    assert.equal(fs.existsSync(path.join(project, f)), false, `${f} should be gone`);
  }
  const exclude = fs.readFileSync(path.join(project, '.git/info/exclude'), 'utf8');
  assert.doesNotMatch(exclude, /vibe-roulette/);
});

test('real randomness lands near 1 in 6', async () => {
  const { randomInt } = await import('node:crypto');
  let hits = 0;
  const n = 60000;
  for (let i = 0; i < n; i++) if (randomInt(6) === 0) hits++;
  assert.ok(Math.abs(hits / n - 1 / 6) < 0.01);
});
