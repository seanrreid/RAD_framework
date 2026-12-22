# Installing and upgrading RAD v3

RAD v3 lives in this repository under `v3/`. To use it in another repository, install a copy of its runtime
with `v3/bin/rad-install`. The copy is self-contained: it has no dependencies and finds its prompts and
configuration relative to its own folder.

> `INSTALL.md` and `install.sh` describe RAD v1. They are removed when v1 is deleted at switchover.

## Requirements

- **Node** 18 or newer.
- **Claude Code CLI** at the path in `.rad/v3/run.config.json` (`claudePath`, default `~/.local/bin/claude`).
- **A trunk-based repository.** `rad-run land` squashes a delivered run onto `main` and pushes it to
  `origin`. A repository that integrates on another branch (for example `staging`) needs to move to
  `main` as its trunk first. Deploy production from a separate branch you fast-forward by hand.
- **Whatever the repository's checks need on `PATH`.** Checks run with a scrubbed environment and a
  throwaway `HOME`, but they keep your `PATH`. A PHP project, for example, needs the right `php` first
  on `PATH` when you run `rad-run`.

## Install

From a RAD_framework checkout:

```bash
v3/bin/rad-install --dir /path/to/repo
```

The target must be the top level of a git repository, and must not be RAD_framework itself. The installer
writes three things and nothing else:

| Path | What it is |
|---|---|
| `.rad/v3/` | v3's runtime: `bin/`, `src/`, `prompt/`, `templates/`, `gate.config.json`, `run.config.json`, `package.json` (never `test/`) |
| `.claude/skills/rad/SKILL.md` | The `/rad` skill, which drafts with `.rad/v3/bin/rad-run` |
| `.rad/v3/installed.json` | The source commit and the sha256 of every installed file |

It never commits, never runs the target's code, and never touches `.rad/check-setup.json`. Review the
result and commit it yourself.

`.rad/` is a protected path for v3: a spec whose Scope touches it is always `normal` size, so a run can't
quietly edit RAD itself.

## Check setup (repositories with a build step)

Checks run in a fresh clone, which has no installed dependencies, no `.env` and no built assets. If the
repository needs any of those, commit `.rad/check-setup.json`: a JSON array of shell commands, run in order
before any check.

```json
[
  "composer install --no-interaction --no-progress --prefer-dist",
  "php -r \"copy('.env.example', '.env');\"",
  "php artisan key:generate --no-interaction",
  "npm ci --no-audit --no-fund",
  "npm run build"
]
```

- It runs at draft time, at `rad-run start`, in the run workspace before the session starts (so the
  session can run checks itself), and at the end gate.
- It is read from the approved snapshot commit, so a run can't change its own setup.
- Commands get the same scrubbed environment and throwaway `HOME` as checks, and the same timeout as a
  check (120 seconds each). Test the commands in a fresh clone with an empty `HOME` before committing them.
- If a command fails, the result is `setup-failed`, naming the command, its exit status and the last 600
  characters of its output. It is never counted as a red or green check.
- Setup output must be gitignored (`vendor/`, `node_modules/`, `.env`, built assets). Anything it creates
  that git would track ends up in the run's diff and fails the gate as out of scope.

## Using v3 in the repository

```bash
/rad "one-line idea"                         # in Claude Code: drafts a spec and red tests, asks at most one question
.rad/v3/bin/rad-lint docs/specs/<spec>.md    # lint a spec by hand
.rad/v3/bin/rad-run approve --spec docs/specs/<spec>.md
.rad/v3/bin/rad-run start   --spec docs/specs/<spec>.md
.rad/v3/bin/rad-run run     --spec docs/specs/<spec>.md --prompt-file <task.txt> --run <run-id>
.rad/v3/bin/rad-run queue                    # delivered runs waiting to be landed (cap 2)
.rad/v3/bin/rad-run land    --spec docs/specs/<spec>.md --run <run-id>
.rad/v3/bin/rad-run discard --spec docs/specs/<spec>.md --run <run-id> --reason "<why>"
.rad/v3/bin/rad-run clean                    # remove landed and discarded run workspaces
```

Commit the spec and its frozen tests as one snapshot commit before `approve`, and don't push it: `land`
pushes the snapshot and the squashed change together. Keep only one red snapshot unpushed at a time,
because `land` pushes every local commit on `main`.

Run workspaces live under `~/.rad-v3/runs/`; the event log lives in `.git/rad-v3/`.

## Upgrade

Rerun the installer from an updated RAD_framework checkout:

```bash
v3/bin/rad-install --dir /path/to/repo
```

- Files whose hash still matches `installed.json` are replaced; files v3 no longer ships are removed.
- If any installed file was edited or deleted locally, or something the installer didn't write sits where it
  would write, it refuses, names the files and changes nothing. This includes `.rad/v3/run.config.json`:
  editing it locally (for example a different `claudePath`) blocks the next upgrade until you restore it.
- A broken `installed.json` is refused.

There is no uninstall command yet. To remove v3, delete `.rad/v3/` and `.claude/skills/rad/`.

## Moving a repository from RAD v1 to v3

```bash
v3/bin/rad-install --remove-v1 --dir /path/to/repo
v3/bin/rad-install --dir /path/to/repo
```

`--remove-v1` reads v1's manifest at `.rad/installed.json` and:

- deletes every listed file that is unchanged, and keeps and names any you edited;
- deletes files carrying v1's `generated by rad generate` marker under `.claude/`, `.codex/` and `.agents/`;
- deletes v1's project data: `.agents/` plans, state, findings, research, logs, architecture and epics, plus
  `.rad/config.yml`, `.rad/agents/`, `.rad/skills/`, `.rad/upgrade-pending/`, `.rad/upgrade-backup/` and the
  manifest itself;
- removes v1's deliver-gate hook and `harness/cli.js` permissions from `.claude/settings.json`, keeping
  everything else;
- removes directories left empty, and prints every path it deleted or kept.

It never touches `.rad/v3/`, `.rad/check-setup.json` or `.claude/skills/rad/`, never commits, and refuses
(changing nothing) without a valid v1 manifest, outside a git repository, or when a file it would delete has
uncommitted changes. Everything it deletes stays in git history.

Afterwards, check `.claude/settings.json` for other v1-era permissions (for example `Bash(scripts/*)`) and
any docs that still mention v1 commands.

## Review minutes

Log how long a review took and compare RAD tickets with unmanaged ones:

```
.rad/v3/bin/rad-review-minutes log --ref PR-12 --arm rad --minutes 18 [--lines 80] [--rounds 2] [--note text]
.rad/v3/bin/rad-review-minutes report
```

Rows go to `.rad/review-minutes.jsonl` under the current directory (override with `RAD_REVIEW_MINUTES_FILE`).
`report` compares the arms' medians only once both have at least five rows. Invalid input exits 2 and writes nothing.
