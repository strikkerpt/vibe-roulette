# 🔫 vibe-roulette

Growing tired of the monotony of being a meat proxy? Want to boost those dopamine levels while coding again? I gotcha!

Presenting Vibe Roulette, the Russian Roulette version for vibe coders. Arm a project, keep prompting your AI agent, and every prompt has a 1 in 6 chance of deleting the project: code and git history, gone.

Works in git repos and in plain folders you're just playing around in. Only the armed project is affected. Nothing else on your computer is touched. I want to make your heart skip a beat, not stop completely!

## How does it work?
It's not on npm, so you run it straight from GitHub with `npx github:strikkerpt/vibe-roulette`. Run it in your project folder to arm it:

```
$ npx github:strikkerpt/vibe-roulette

  🔫 Vibe Roulette  v0.1.0
  Project:   ~/code/my-app
  Harnesses: Claude Code, GitHub Copilot CLI
  Odds:      1 in 6, every prompt
  ⚠  On a BANG, this folder and its git history are permanently deleted.

  Type the project name to arm (my-app): my-app
  ✔ Armed. Good luck.
```

Then open your agent and vibe as usual:

```
> add a dark mode toggle
  🔫 *click*  ·  4 prompts survived  ·  1 in 6

> now make the header sticky
  💥 BANG. my-app is gone, code and git history. You survived 4 prompts.
```

## Commands

| Command | What it does |
| --- | --- |
| `npx github:strikkerpt/vibe-roulette` | Arm the current project (same as `arm`) |
| `npx github:strikkerpt/vibe-roulette status` | Odds, survival streak, chance of dying soon |
| `npx github:strikkerpt/vibe-roulette disarm` | Remove everything vibe-roulette added |

Options for `arm`:

| Option | |
| --- | --- |
| `--odds <n>` | 1-in-n per prompt (default 6) |
| `--only claude,copilot` | Only these harnesses |
| `--all` | Every supported harness |
| `--dry-run` | Practice mode: a BANG only resets your counter |
| `--no-remote` | Don't wipe the git remote(s) on a BANG |
| `-y, --yes` | Skip typing the project name |

## Supported harnesses

| Harness | Hook | Where it's written | Blocks the prompt on BANG |
| --- | --- | --- | --- |
| Claude Code | `UserPromptSubmit` | `.claude/settings.local.json` | ✅ |
| GitHub Copilot CLI | `userPromptSubmitted` | `.github/hooks/vibe-roulette.json` | ❌ (shows a warning) |
| Cursor | `beforeSubmitPrompt` | `.cursor/hooks.json` | ✅ |
| Codex CLI | `UserPromptSubmit` | `.codex/hooks.json` | ✅ |
| Gemini CLI | `BeforeAgent` | `.gemini/settings.json` | ✅ |

`arm` detects which agents you have installed and only writes those, unless you pass `--all` or `--only`.

## Safety rules

I know it sounds scary, but don't worry, I vibe-coded all this so it will work for sure! The spin script deletes **nothing** unless every check passes:

- **Git projects:** the target is the root of a standalone repo (`.git` is a real folder, not a worktree or submodule).
- **Plain folders:** the folder can't contain other git projects, and it can't have more than 5,000 files (not counting `node_modules`, `dist` and similar). If a big folder really is one project, run `git init` and arm it as a git project.
- The folder isn't a drive root, a system folder, your home folder, or a folder that contains your home folder.
- The folder isn't a typical "folder of projects" directly in your home folder (`~/Projects`, `~/Desktop`, `~/code`, …).
- `.roulette/state.json` exists and was created for **this exact path**. A copied or cloned repo stays inert until it's armed itself.
- The folder isn't a symlink, and deletion doesn't follow symlinks out of the project.

If anything fails or errors, the prompt goes through and nothing is deleted.

Arming requires typing the project name. Codex and Gemini will also ask you to trust the new hook the first time.

**Pushed to GitHub (or any other remote)? That gets wiped too.** On a BANG the remote is left with a single commit holding `gg.md`, and every other branch and tag is deleted. The repo itself stays. Use `--no-remote` to only lose the local copy.

