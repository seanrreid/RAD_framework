# RAD Configuration Reference

The full reference for configuring RAD: the `.rad/config.yml` schema, the
`rad config` command, every `RAD_*` environment variable, and the approval,
branch and label rules. `CLAUDE.md` keeps only a short pointer here (#87) — it
is injected into every session, so the reference lives in this file instead.

Two layers of configuration:

- **Config data** — platform, default branch, roles and the agent scope map —
  lives in `.rad/config.yml` and is the single authoritative source. Every
  reader takes it from there (`node harness/cli.js config get <key>`), never
  from `CLAUDE.md`.
- **Runtime knobs** — the `RAD_*` environment variables below. All are
  optional and backward-compatible unless a section says otherwise.

---

## `.rad/config.yml` schema

Validated by `validateConfig` in `harness/config.js`. Validation is
**fail-closed**: an unknown key at any level is an error, never ignored, and a
template placeholder identity (any value starting with `[`, e.g.
`[your GitHub username]`) is an error, never accepted.

```yaml
version: 1
platform: github        # github | gitlab | bitbucket | forgejo | manual
default_branch: main
agent:                  # optional; see Agent Adapter below
  adapter: command      # command | sdk | acp
  command: claude -p    # required for command/acp; must be absent for sdk
roles:
  architect:
    - you@example.com
  developers: []
  designers: []
agent_scope_map:
  - agent: quality-reviewer
    type: reviewer
    reads: current diff or specified files, CLAUDE.md conventions
    roles: [architect, developer, designer]
settings:               # optional; see Settings below
  high_risk_patterns: '(^|/)(auth|billing)(/|$)'
  hooks_dir: scripts/hooks
playbook_kinds: [env-knob, hook-point, event-type, severity-pattern]  # optional
```

| Key | Type | Required | Rules |
|-----|------|----------|-------|
| `version` | integer | yes | Must be exactly `1` (the only schema version the reader understands). |
| `platform` | string | yes | One of `github`, `gitlab`, `bitbucket`, `forgejo`, `manual` (mirrors `scripts/detect-platform.sh`). |
| `default_branch` | string | yes | Non-empty. |
| `agent` | mapping | no | The wave agent for `rad deliver` (and the review fallback for `rad review`). Only the keys `adapter`, `command`; any other key is an error (`unknown key agent.<key>`). A non-mapping value is an error (`agent must be a mapping`). Written after `default_branch`. See [Agent Adapter](#agent-adapter). |
| `agent.adapter` | string | yes, when `agent` is present | One of `command`, `sdk`, `acp`; anything else is an error. |
| `agent.command` | string | for `command` / `acp` | Required (non-empty, single line) when `agent.adapter` is `command` or `acp`; must be **absent** when it is `sdk`. Same meaning as `RAD_AGENT_CMD`. |
| `roles` | mapping | yes | Only the keys `architect`, `developers`, `designers`. |
| `roles.architect` | list of strings | yes | At least one identity; each a non-empty string and not a placeholder. |
| `roles.developers` | list of strings | no | Absent means `[]`. Each entry a non-empty, non-placeholder string. |
| `roles.designers` | list of strings | no | Absent means `[]`. Each entry a non-empty, non-placeholder string. |
| `agent_scope_map` | list of mappings | no | Each row has only the keys `agent`, `type`, `reads`, `roles`. |
| `agent_scope_map[].agent` | string | yes | Non-empty. |
| `agent_scope_map[].type` | string | yes | Non-empty (e.g. `parent-orchestrator`, `role-orchestrator`, `context-tool`, `reviewer`). |
| `agent_scope_map[].reads` | string | yes | Any string (may be `nothing`). |
| `agent_scope_map[].roles` | list of strings | yes | At least one entry; each non-empty, non-placeholder. |
| `capabilities` | mapping | no | Only the key `deny`; any other key is an error (`unknown key capabilities.<key>`). A non-mapping value is an error (`capabilities must be a mapping`). See [Capabilities](#capabilities). |
| `capabilities.deny` | list of strings | no | Absent means nothing is denied. Each entry one of `fs_read`, `fs_write`, `shell`, `net`, `mcp`; anything else is an error (`capabilities.deny[<i>] is not a capability class`). A non-list is an error (`capabilities.deny must be a list`). |
| `settings` | mapping | no | Only the keys `high_risk_patterns`, `hooks_dir`, `land`; any other key is an error (`unknown key settings.<key>`). A non-mapping value is an error (`settings must be a mapping`). See [Settings](#settings). |
| `settings.high_risk_patterns` | string | no | Non-empty; must not contain a line break. Same meaning as `RAD_HIGH_RISK_PATTERNS`. |
| `settings.hooks_dir` | string | no | Non-empty; must not start with `-` or contain a line break. Same meaning as `RAD_HOOKS_DIR`; resolved relative to the repo root. |
| `settings.land` | boolean | no | `true` or `false` (default `false`); anything else is an error (`settings.land must be a boolean (true or false)`). Enables `scripts/land.sh` for light-tier plans. `RAD_LAND` overrides it. |
| `playbook_kinds` | list of strings | no | Allowed playbook kinds. Absent means the default `env-knob`, `hook-point`, `event-type`, `severity-pattern`. Non-empty, each entry a kebab-case string (`^[a-z][a-z0-9-]*$`), no duplicates; a non-list is an error (`playbook_kinds must be a list`). Written last. See [playbooks.md](playbooks.md). |

The top-level document must be a YAML mapping. Any role list (and a scope-map
row's `roles`, and `capabilities.deny`) may be written as a lone string — it is
normalized to a one-item list before validation.

The scope map is generated by `/architect:rad-design`; re-run `/architect:rad-design` after
architecture changes rather than editing rows by hand.

### Settings

The optional `settings:` block lets a repo commit a value for a runtime knob
instead of exporting the env var on every machine. Three keys are supported:

| Key | Env var | Built-in default |
|-----|---------|------------------|
| `high_risk_patterns` | `RAD_HIGH_RISK_PATTERNS` | the pattern in [Plan Lint — High-Risk Paths](#plan-lint--high-risk-paths) |
| `hooks_dir` | `RAD_HOOKS_DIR` | `scripts/hooks` |
| `land` | `RAD_LAND` | `false` |

`land` is a boolean. `RAD_LAND` accepts `true`/`1`/`false`/`0`; any other
non-empty value is an error, never read as false. `harness/config.js` exports
`resolveLand(settings, env)` for the resolution.

**Land is off by default.** When on, `rad deliver` runs `scripts/land.sh` in
place of `open-pr.sh` and pushes the work branch straight to the default branch
as a fast-forward, with no PR. Only a `Tier: light` plan whose declared paths
are all outside `.rad/`, `harness/` and `scripts/` is eligible. `land.sh` exit
`0` is landed, exit `3` (not eligible) falls back to the deliver PR, and any
other exit stops the run `finish-failed`. A malformed `RAD_LAND` makes
`rad deliver` exit 2 before any event is appended. See
[`harness-state-store.md`](harness-state-store.md) for the event sequence and
recovery.

Precedence, for each key: the env var when set and non-empty → `settings.<key>`
in `.rad/config.yml` → the built-in default. An empty env var counts as unset.
A missing `.rad/config.yml` means no settings (the default applies). An
**invalid** config is an error, never treated as absent: `scripts/lint-plan.sh`
exits 1 naming the reason, `scripts/check-approval-blockers.sh` exits 2, and
`rad deliver` exits 2 before appending any event. Run `rad config settings` to
see which source each value comes from.

A preset (see [INSTALL.md](../INSTALL.md#presets)) can seed these keys, but only
when absent: `rad install-preset` appends a `settings:` block only when the
config has none. When a block already exists the config is left untouched and
each preset key the block lacks is reported `unseeded` for you to add by hand.

### Platform

`manual` mode: platform scripts print instructions instead of calling CLI tools.
Run `scripts/detect-platform.sh` to auto-detect from your git remote.
`scripts/detect-platform.sh` honors this `platform:` setting first, falling back to the origin URL only when it is absent; an invalid value means `manual`, and `manual` never calls a host CLI (#156).

### Role Assignments

Architects approve plans via `/architect:rad-approve` and merge deliver PRs.
Developers and designers plan and deliver but cannot approve their own plans.

---

## `rad config` command

Run as `node harness/cli.js config <action>` (or `rad config <action>`). Exit
code `2` always means bad argv (usage).

| Command | What it does | Exit codes |
|---------|--------------|------------|
| `rad config get <key>` | Prints the value at a dotted key (e.g. `platform`, `roles.architect`). Lists print one item per line; scope-map rows print as compact JSON. | `0` found · `3` key absent · `1` config missing or invalid · `2` usage |
| `rad config validate` | Loads and validates `.rad/config.yml`, printing every error. | `0` valid · `1` missing or invalid · `2` usage |
| `rad config init [--architect <id>] [--platform <p>] [--default-branch <b>] [--agent <claude\|codex> \| --agent-cmd <cmd> [--agent-adapter <command\|acp>] \| --agent-adapter sdk] [--force]` | Writes a fresh `.rad/config.yml` (added in #172). `--architect` defaults to `git config user.email`. Refuses to overwrite an existing file without `--force`. | `0` written · `1` no architect identity, invalid values, or file exists without `--force` · `2` usage |
| `rad config migrate [--from <path>] [--force]` | Upgrades a pre-#87 install: builds `.rad/config.yml` from the config blocks of an old `CLAUDE.md` (default `./CLAUDE.md`, or `--from <path>`). Never edits the source file; prints the blocks to remove. Refuses to overwrite without `--force`. | `0` written · `1` file exists without `--force`, source unreadable, required key missing, or result invalid · `2` usage |

| `rad config settings` | Prints one line per [setting](#settings), `<key>\t<source>\t<value>`, with `<source>` one of `env`, `config`, `default`. A default prints its value as `(built-in)`. | `0` resolved · `2` invalid config, a malformed `RAD_HOOKS_DIR`, or any argument (usage) |

A missing `.rad/config.yml` is reported as `rad: no .rad/config.yml — run 'rad config migrate'`
(except by `rad config settings`, which reports every unset setting on its default).

### `rad capabilities`

Run as `node harness/cli.js capabilities <feature> [--plan <path>]`. A read-only,
adapter-agnostic view of each wave's effective [capability classes](#capabilities):
it reads `.agents/plans/<feature>.md` (or `--plan`, relative to the repo root) and
the `capabilities.deny` list, resolves them through the same helper `rad deliver`
uses (so a refusal reads the same), and writes nothing and appends no event. The
command-adapter refusal and the SDK tool mapping are deliver-time checks and are
not applied here.

Output is one line per wave:

```
wave 1: fs_read, fs_write, shell (default)
wave 2: fs_read (wave)
wave 3: fs_read, fs_write (default); denied: shell
```

The source in parentheses is `default` (nothing declared), `plan` (the plan-header
line), or `wave` (the wave's own line). `; denied: <classes>` appears when the deny
list narrowed an implicit default.

| Exit | Meaning |
|------|---------|
| `0` | resolved and printed |
| `1` | no plan doc at the path, or `.rad/config.yml` exists but is invalid |
| `2` | bad argv, a malformed `Capabilities:` line, or a denied explicit request |

`/architect:rad-approve` runs this command in Step 2 and shows its output as a
**Capabilities** block in the review summary (advisory: a non-zero exit renders
`Capabilities: <message> — deliver will refuse this plan` but never blocks
approval).

---

## Environment Variables and Rules

### Agent Adapter

`rad deliver` runs each wave through one agent. All three adapters honor the
provider-neutral wave contract in `docs/rad-wave-contract.md`. Commit the choice
in `.rad/config.yml`:

```yaml
agent:
  adapter: command      # command | sdk | acp
  command: claude -p    # required for command/acp; omit for sdk
```

**Presets.** `rad config init --agent claude|codex` (and
`install.sh --agent claude|codex`) write a preset block:

| Preset | `agent.adapter` | `agent.command` |
|--------|-----------------|-----------------|
| `claude` | `command` | `claude -p` |
| `codex` | `command` | `codex exec` |

Anything else is written with `rad config init --agent-cmd "<cmd>"` (optionally
with `--agent-adapter command|acp`; default `command`) or
`--agent-adapter sdk`, or by editing the file.

**Precedence is all-or-nothing.** If either `RAD_AGENT` or `RAD_AGENT_CMD` is
set (non-blank), the environment decides **everything**, exactly as before
`agent:` existed, and `agent:` is ignored entirely — the two sources are never
mixed field by field. Only when neither variable is set does `agent:` apply.

**No agent, no run.** With neither the environment nor `agent:` naming an agent,
`rad deliver` exits **2** with `no agent configured — set agent: in
.rad/config.yml (rad config init --agent claude|codex) or
RAD_AGENT/RAD_AGENT_CMD` — before any worktree is created or event appended. An
invalid `.rad/config.yml` with no environment agent is reported as the invalid
config instead.

The environment variables (still honored, and they win when set):

```
RAD_AGENT:     command   # command | sdk | acp  (default: command when only RAD_AGENT_CMD is set)
RAD_AGENT_CMD:           # the CLI to spawn, required when RAD_AGENT=command or acp
```

- `command` — spawns an operator-configured CLI agent (`agent.command` or
  `RAD_AGENT_CMD`, e.g. `claude -p`, `codex exec`, `aider`). Requires **no**
  `ANTHROPIC_API_KEY`; credentials are the configured command's concern.
- `sdk` — drives the Claude Agent SDK; requires `ANTHROPIC_API_KEY`.
- `acp` — spawns the command as an Agent Client Protocol v1 agent under the
  same allow-listed env as `command`. Requires **no** `ANTHROPIC_API_KEY`; the
  agent must already be authenticated. `{prompt}` is rejected and models are
  ignored with a warning (see the `acp` adapter section of
  `docs/rad-wave-contract.md`). Any other `RAD_AGENT` value exits 1 with
  `expected command | sdk | acp`.

**Env-less auth contract (command and acp paths).** The agent command
(`RAD_AGENT_CMD` or `agent.command`) runs under an
**allow-listed** env — only `PATH HOME LANG LC_ALL TMPDIR TERM USER` are
forwarded — so it must authenticate **without inherited env vars**: on-disk
credentials or the OS keychain, not an env-injected token (an exported
`ANTHROPIC_API_KEY`, `GH_TOKEN`, etc. never reaches it).

```
RAD_AGENT_PREFLIGHT: off   # exactly `off` skips the startup probe; unset/anything else runs it
RAD_AGENT_PREFLIGHT_TIMEOUT_SECONDS: <positive integer>   # probe deadline (default 60)
RAD_WAVE_TIMEOUT_SECONDS: <positive integer>   # per-wave deadline (default 600)
```

Before Wave 1, `rad deliver` runs a **startup preflight** on the command path: it
spawns `RAD_AGENT_CMD` once under the same env with one tiny prompt (one small
model call per deliver). If it exits non-zero, cannot spawn, or times out,
deliver exits 1 with `RAD_AGENT_CMD failed to start under the adapter env (it
must authenticate without inherited env vars): <error>` — before any event is
appended (in worktree mode the probe runs inside the new worktree, which is then
preserved). On the acp path the probe is the ACP handshake only (`initialize`
and `session/new`, no prompt and no model cost), and a failure exits 1 with
`RAD_AGENT_CMD failed the ACP handshake: <error>`. The SDK path and an injected
`runWave` never probe.
`RAD_AGENT_PREFLIGHT_TIMEOUT_SECONDS` sets the probe deadline (default **60**); a
malformed value (non-numeric, zero, negative) is a hard error — **exit 2**, never
a silent fall back. It is not validated when `RAD_AGENT_PREFLIGHT=off`, since no
probe runs.
`RAD_WAVE_TIMEOUT_SECONDS` sets each wave's wall-clock deadline on the command
and acp paths (default **600**); a wave that runs past it ends as
`fail-timeout`. The SDK path ignores it. Unset or empty keeps the default; a
malformed value (non-integer, zero, negative, whitespace) makes `rad deliver`
**exit 2** before any wave or event, with `rad deliver: RAD_WAVE_TIMEOUT_SECONDS
must be a positive integer (got '<raw>')`. If your
agent genuinely needs an env-injected credential, configure a **wrapper script**
as `RAD_AGENT_CMD` that loads the secret itself and execs the agent — keeping
re-injection an explicit operator act (the allow-list is deliberately not
widened).

See `docs/rad-cli.md` for selection details and per-path credential rules.

### Branch Conventions

One work branch per feature, cradle-to-grave (plan → approval → code). It is the
head of the single deliver PR. `plan/` and `deliver/` are retired.

```
work branches: rad/[feature-name]
```

The branch is cut from `default_branch` by `/team:rad-plan` (or `/team:rad-adopt`), recorded
in the plan doc's `Branch:` header, and never merged piecemeal — the plan doc and
code reach `default_branch` together via the deliver PR. To use a different prefix,
set `RAD_BRANCH_PREFIX` (e.g. `RAD_BRANCH_PREFIX=feature/`) in your environment.

### Cost & Frugality

All knobs are OPTIONAL and backward-compatible — absent, deliver behaves as before.

```
RAD_TOKEN_BUDGET: <positive integer>          # per-deliver cumulative token ceiling
RAD_MAX_FAILED_ATTEMPTS: <positive integer>   # cumulative failed wave-attempt cap
```

A `RAD_TOKEN_BUDGET` value that begins with a positive integer arms the budget (it is
parsed with `parseInt`, so any text after the leading integer is ignored). When it is
unset, empty, `0`, or has no leading positive integer, the budget stays unarmed and
`rad deliver` writes one line to stderr at start (before any wave) saying no token cap
applies; the breaker itself is unchanged.

When `RAD_TOKEN_BUDGET` is valid but a wave reports no `usage`, the breaker cannot
trip; `rad deliver` writes one stderr line naming the variable and the wave (once
per run). To meter the `claude` CLI, use the usage wrapper:

```yaml
agent:
  adapter: command
  command: "node scripts/claude-usage.mjs"
```

Do not hard-code `{model}` in that command (it is substituted only when a model is
set). With the wrapper, `RAD_TOKEN_BUDGET` counts input + output + cache creation +
cache read tokens per wave, so a trivial call already costs about 27K; `cost` is
reported separately and is not counted. See `docs/rad-wave-contract.md`.

The wrapper passes `--permission-mode acceptEdits` unless the `command:` already
forwards a `--permission-mode` of its own. Under `acceptEdits` code, `AGENTS.md`,
`CLAUDE.md` and `.rad/skills/**` are writable, while `.claude/` stays protected
(generated output, produced by `rad generate` from `.rad/`). Shell commands (tests,
`rad generate`) are not covered; forward `--allowedTools "Bash(...)"` in the
`command:` string to allow them.

`RAD_MAX_FAILED_ATTEMPTS` (opt-in) stops deliver with `failed-attempt-cap` once the
non-success wave-attempts since the latest `deliver-stopped` reach it; a malformed
value (non-numeric, zero, negative) is a hard error — **exit 2** before any event.
`rad deliver` exits **0** complete, **1** failed, **2** usage/config, **3** needs a
human decision (see the Stop contract in `docs/rad-wave-contract.md`).

When set, `rad deliver` (the harness spine) sums each wave's recorded token usage
and, before starting the next wave, stops gracefully once the running total reaches
or exceeds the budget — a structured `stopped: token-budget` terminal (no throw),
recorded as a `wave-failed` event with `reason: token-budget`. Unset/0/non-numeric
disables the breaker. Waves whose adapter reports no usage contribute 0.

**Per-wave model tiering.** A plan may run cheaper waves on smaller models. Inside a
`### Wave N` block, an optional `Model:` line selects the model for that wave only:

```markdown
### Wave 1
Model: claude-haiku-4-5

### Wave 2
Model: claude-opus-4-8
```

Waves without a `Model:` line use the deliver default. See `docs/rad-cli.md` for the
full description and the `RAD_TOKEN_BUDGET` example.

### Per-Wave Verification

OPT-IN and backward-compatible — absent, the wave gate behaves exactly as before.

Alongside `Model:`, a `### Wave N` block may carry an optional `Verify:` line naming
the shell command the HARNESS runs after that wave:

```markdown
### Wave 1
Model: claude-haiku-4-5
Verify: npm test --prefix harness

### Wave 2
Verify: bash scripts/test-check-verify.sh
```

**The absent-declaration guarantee.** A wave with no `Verify:` line runs no command and
records no `verify` key — a plan declaring none anywhere produces a **byte-for-byte
identical** event sequence to a run of the same RAD version without verification.
(Since #119 every run's sequence includes a `wave-started` before each agent run, so
the baseline is the same version, not a pre-#119 log.) Opting in is the only way to
change behavior.

**What it adds.** Without it, the per-wave gate is `scripts/check-tests-present.sh` — a
file-PRESENCE check: a wave can create every promised test file, have all of them fail,
and still advance. A declared command is executed by `scripts/check-verify.sh` (through
the deliver spine's injected `sh` port — `spine.js` never runs arbitrary shell itself)
and its REAL exit code is read. A non-zero code demotes the wave to the existing
`fail-tests` outcome through the matrix; the frozen 7-outcome vocabulary gains nothing.
The two gates stay separate and neither replaces the other (issue #91).

The command is arbitrary shell from a **human-approved plan** — approval is the trust
boundary, unchanged. `check-verify.sh` contains the execution: an allow-listed env
subset (`PATH HOME LANG LC_ALL TMPDIR TERM USER` via `env -i`, so no exported credential
reaches the command), a hard timeout, and a bounded output excerpt (40 lines / 8000
bytes) so a failing suite cannot flood the retry prompt.

```
RAD_VERIFY_TIMEOUT_SECONDS: <positive integer>   # wall-clock ceiling per declared command
```

Defaults to **600** seconds. A malformed value (non-numeric, zero, negative) is a **hard
error — exit 2** at the check boundary, never a silent fall back to the default: an
operator typo must not quietly restore a ten-minute ceiling. A command that exceeds the
ceiling is killed and reported with the reserved exit code **124**, which the spine maps
to the existing `fail-timeout` outcome (matrix action `surface`, a terminal) rather than
`fail-tests` (`revision`) — **a retry cannot fix a hang**, so it surfaces to the operator
instead of burning the attempt budget.

### Capabilities

OPT-IN and backward-compatible (#85) — absent, every wave runs exactly as before.

A wave's **capability classes** name what its agent may do. The vocabulary is fixed:

| Class | Grants |
|-------|--------|
| `fs_read` | reading and searching files |
| `fs_write` | writing and editing files |
| `shell` | running shell commands |
| `net` | web fetch and web search |
| `mcp` | MCP server tools (reserved; refused in v1) |

**The default.** A wave with nothing declared gets `fs_read, fs_write, shell` —
today's behavior.

**Declaring.** A `Capabilities:` line in the plan header (before the first `## `
heading) sets the plan default; a `Capabilities:` line in a `### Wave N` block —
the same per-wave line convention as `Model:` and `Verify:` — sets that wave's set
and **replaces** the plan line for that wave (the two are not merged):

```markdown
Capabilities: fs_read, fs_write, shell

### Wave 2
Capabilities: fs_read
```

Classes are comma- or space-separated and case-insensitive; duplicates collapse.
An empty value, an unknown class, or a second `Capabilities:` line in the same
scope (plan header or one wave) is a refusal.

**Deny wins.** `capabilities.deny` in `.rad/config.yml` removes classes at every
layer:

```yaml
capabilities:
  deny: [net, mcp]     # a lone string (deny: net) is a one-item list
```

- An **explicit** request (a plan or wave line) for a denied class **refuses** the
  run — it is never silently dropped. Fix the plan line or the deny list.
- An **implicit** default narrowed by deny is not refused: the wave runs with the
  narrowed set, and the narrowing is recorded.
- A deny entry the wave never requested does not constrain that wave.

A missing `.rad/config.yml` means no deny list; an existing but invalid one makes
`rad deliver` exit 2 (a deny list that cannot be read is not an empty one).

**Adapter enforcement.** An unconstrained wave (no declaration, nothing denied)
gets exactly today's SDK `allowedTools`: `Read, Write, Edit, Bash, Glob, Grep`. A
constrained wave on the `sdk` adapter gets the mapped tools only:

| Class | SDK tools |
|-------|-----------|
| `fs_read` | `Read`, `Glob`, `Grep` |
| `fs_write` | `Write`, `Edit` |
| `shell` | `Bash` |
| `net` | `WebFetch`, `WebSearch` |
| `mcp` | refused — the sdk adapter configures no MCP servers |

The `command` adapter cannot restrict an agent CLI's tools, so it **refuses** any
constrained wave narrower than all five classes. In v1, a narrowed plan needs
`RAD_AGENT=sdk`.

**Refusals.** Every capability refusal (malformed line, denied explicit request,
invalid config, an adapter that cannot honor the set) exits **2** before any event
is appended; in worktree mode the worktree is preserved.

**The absent-declaration guarantee.** `wave-started` records a `capabilities` key
only for constrained waves. A plan that declares nothing (with nothing denied)
produces a **byte-identical** event sequence to a run without the feature.

**Not a sandbox.** Classes are enforced at the tool level only. `shell` subsumes
`net` and `fs_write` — an agent with `Bash` can still reach the network and write
files. Enforcement lives in `rad deliver`; the `/team:rad-deliver` skill only runs that
command, so its waves get the same enforcement (the calling session itself is not
restricted).

**Review surfaces.** `scripts/lint-plan.sh` warns (never errors) once per scope and
class when a `Capabilities:` line requests `net` or `mcp`:
`capability request (beyond the default — architect review): <plan|wave N> requests <class>`.
`/architect:rad-approve` shows each wave's resolved set from [`rad capabilities`](#rad-capabilities)
in its review summary; approving the plan accepts its declared capabilities.

### Worktree Isolation

ON by default (**breaking change**, #61) — `rad deliver` isolates every run into a git
worktree. Opt out with `RAD_WORKTREE=0` (that exact value only).

```
RAD_WORKTREE:     0                       # exactly `0` opts out; unset/empty/anything else = isolated
RAD_WORKTREE_DIR: <directory path>        # optional base dir for the isolated tree
```

Only the literal `0` turns isolation off, so a typo cannot silently disable it. The
`rad deliver` CLI isolates the run into a git worktree on the work branch (create →
active → complete-on-success / preserve-on-failure). A `.rad-worktree.json` marker
guards teardown — the lifecycle refuses to remove an unmarked dir. Worktree creation
failure fails the run (exit 1); it never falls back to the main checkout. A preserved
tree (failure or stop) prints its path and the cleanup command
`scripts/worktree-lifecycle.sh remove <feature> <dir>`.

If the work branch is checked out in the main checkout: **clean** → `rad deliver`
switches it to the default branch (printing a notice) and continues; **dirty** → exit 2
with the exact commands to run (commit or stash, then `git checkout <default>`) —
nothing is stashed or discarded for you. If the branch is checked out in another
worktree → exit 2 (see `git worktree list`).

In worktree mode the approved gate, the plan doc, and the event log are all read from
the **work branch**, not the main checkout: the gate is evaluated over the branch tip's
log (`git show <branch>:.agents/state/<feature>/events.jsonl`) before any worktree is
created (fail-closed if unapproved or absent), then the plan, state store, agent, and
spine are rooted at the worktree — so events are written in the worktree (on the work
branch) and the main tree is left unmodified. This is what makes Lane B plans (plan +
approval only on the work branch) deliverable under isolation.

The `/team:rad-deliver` **skill** only runs `rad deliver`, so the same isolation applies to
it. The `RAD_WORKTREE=0` opt-out is recorded as the one unguarded bypass of the
`deliver-runs-isolated` invariant. See `docs/rad-cli.md` for the full lifecycle.

### Portable Sync

OPTIONAL and backward-compatible — absent, sync is OFF and the verbs behave exactly
as before (no push, no fetch, no new events — byte-for-byte today's behavior).

```
RAD_SYNC: <any non-empty value>   # opt-in plain-git sync folded into the rad verbs
```

`RAD_SYNC` is read in three places, and only there:

- `harness/cli.js` — after a record-only `rad approve --no-commit` and after a
  completed `rad deliver`, it runs `scripts/git-sync.sh push <work-branch>`. A
  failed push, a missing helper or a spawn error never fails the verb.
- `scripts/check-plan-approved.sh` — before the gate reads the event log, it runs
  `scripts/git-sync.sh fetch-tip <work-branch>`, so an approval recorded on another
  machine is seen without a manual pull. The result is discarded: a failed fetch
  never blocks the gate read, which still fails closed on a missing log.
- `harness/plan-open.js` and `harness/deliver-finish.js` mention the variable only
  to say they ignore it: `rad plan-open` and the deliver finish phase always push,
  with or without `RAD_SYNC`.

`git-sync.sh fetch-tip` compares the local tip with `origin/<branch>` and signals
`diverged` (exit 3, or exit 4 when the fetch fails). That is a signal only: no
caller acts on it, so there is no refusal of a write on a diverged tip; the
`owner-claimed` and `owner-released` events are data-only and do not gate anything.
Transport is plain `git push` and `git fetch`, never the host API (`gh`/`glab`),
with the user's existing git credentials; RAD never prompts for or stores them.
The gate fold (`harness/gates.js`) stays pure. Unset or empty = OFF.

### Plan Lint — High-Risk Paths

OPTIONAL and backward-compatible — absent, `scripts/lint-plan.sh` uses the built-in default.

```
RAD_HIGH_RISK_PATTERNS: <|-separated extended-regex alternation>
settings.high_risk_patterns: <same>   # .rad/config.yml; env wins when non-empty
```

`scripts/lint-plan.sh` scans the union of Files-in-Scope paths and per-task `File:`
paths and emits an advisory **warning** (never an error) for any path matching a
high-risk pattern, flagging it for close architect review. The built-in default is:

```
(^|[/_.-])(o?auth(n|z|entication|enticate|orization|orize)?|payments?|billing|migrations?|secrets?|credentials?|tokens?)([/_.-]|[A-Z0-9]|$)
```

The default matches whole path segments, not substrings — so `authority` and
`tokenizer` are not flagged, but `auth/`, `authentication`, and `migrations/` are.

Set `RAD_HIGH_RISK_PATTERNS` (or `settings.high_risk_patterns` in
`.rad/config.yml`, see [Settings](#settings)) to override the default with your own
`|`-separated extended-regex alternation. An empty env value falls back to the config
key, then the default, and an empty config value is rejected by validation — the
check can be narrowed, never disabled. An approval recorded under a non-default
pattern, from either source, freezes it into the `approved` event as
`approved.data.highRiskPattern`, and CI prints an advisory for it (never blocks).

The lint warning stays advisory, but an un-waived high-risk finding now blocks
`rad approve` (see Approval Rules).

### Plan Lint — Sensitive Content

`scripts/check-sensitive-content.sh plan <plan-file>` complements the path-based
high-risk check: it scans the plan's *prose* for sensitive behavior described in an
innocuously named file. It prints one `sensitive-content:<id>` line per matched id:
`dynamic-eval`, `permission-change`, `destructive-sql`, `credential-handling`,
`network-egress`, `privilege-escalation`. Exit 0 means the scan ran (possibly with no
hits); exit 2 means a missing or unreadable plan, a code fence that is never closed, or
an invalid pattern, with nothing on stdout (a scan error is never reported as "no hits").

The built-in patterns are code-shaped, not bare words: a call such as `eval(`, a command
with an argument such as `curl -s https://...`, `chmod`/`sudo` followed by an argument,
a secret moved by a verb (`logs the api key`), or an assignment such as `password =`.
Plain prose like "evaluation", "regression" or "secret garden" does not match. Across
this repository's own plans the table flags about 2% (guarded by
`scripts/test-check-sensitive-content.sh`).

Only the Context, Scope, wave task `What:` text and Files-in-Scope Change cells are
scanned. Fenced code blocks and the `## Non-Goals`, `### Do Not Touch` and
`## Waivers` sections are ignored, so keep example terms fenced or in Non-Goals.

An un-waived finding is an approval blocker (`scripts/check-approval-blockers.sh`).
Waive one with a `## Waivers` bullet of the form
`- sensitive-content:<id>: <justification>`; the justification must be non-empty and
the id must currently be a finding. Applied waivers are frozen into
`approved.data.waivers`. Clarification markers remain unwaivable.

```
RAD_SENSITIVE_CONTENT_PATTERNS: <extended regex>   # replaces the table; id `custom`
```

A non-default pattern is printed by the blocker check as a
`sensitive-content-patterns\t<pattern>` tag line (never a waiver) and recorded in
the `approved` event as `approved.data.sensitiveContentPattern`. It can replace the
table but never disable the scan: an empty value falls back to the built-in table.

#### Diff mode

`scripts/check-sensitive-content.sh diff <base> <head>` applies the same table (and the
same `RAD_SENSITIVE_CONTENT_PATTERNS` override, reported under `custom`) to the lines
a branch *added*, using the three-dot diff `base...head`. Deleted and context lines are
never flagged. Exclusions: test files (the shared `RAD_TEST_PATH_RE`), markdown (`.md`,
any case), anything under `.agents/`, and `scripts/check-sensitive-content.sh` itself
(its pattern table would otherwise be reported against itself on every edit). An added
comment line is still scanned. Binary files, rename-only changes and an empty diff
yield no hits.

Output is one line per matched id, in built-in table order: `sensitive-content:<id>`, a
tab, the hit count, a tab, then up to 5 comma-separated `path:line` locations in diff
order. The exit code is 0 whether or not there are hits. A usage error, an unsafe ref
(leading dash, newline, or characters outside a safe set), a base or head that does not
resolve to a commit, or an invalid override exits 2 with empty stdout and a message on
stderr; an error is never reported as no hits, and the script writes no file.

Use in review: `harness/digest.js` takes the scan as a `sensitiveDiff` input. A hit with
no waiver becomes a HIGH `sensitive-content` item; a hit covered by a
`sensitive-content:<id>` waiver (frozen approved event first, plan `## Waivers` section
otherwise) becomes `sensitive-content-waived`. A failed or impossible scan shows as
unavailable with its reason, never as zero hits, and never fails the digest.
`/rad-review` runs the scan and reports uncovered hits as an advisory finding: it does
not change READY or NEEDS FIXES, is not a Blocking issue, and an exit 2 is reported
rather than fatal.

### Self-Protected Paths

NOT optional and NOT configurable — unlike the neighboring knobs, this set is
built in. A path set covering RAD's own machinery is **always** treated as
high-risk:

```
^harness/|^scripts/|^\.claude/|^\.codex/|^\.agents/skills/|^\.agents/state/|(^|/)gates\.ya?ml$|(^|/)matrix\.ya?ml$|^\.rad/
```

`scripts/lint-plan.sh` always emits an advisory warning for such a path
regardless of `RAD_HIGH_RISK_PATTERNS`. Rationale: a change to RAD's own
machinery always requires architect review.
`.rad/config.yml` — the authoritative roles, platform, default branch and agent
scope map — is self-protected too, so a plan that edits RAD's config is always
flagged for architect review.

When a plan has a self-protected path in scope **and** its last wave declares no
`Verify:`, `scripts/lint-plan.sh` adds a further advisory warning suggesting
`Verify: exec bash scripts/verify-all.sh` (see #236). The warning never changes
the exit code. `verify-all.sh` runs the repo's CI checks locally in one pass
(`--list` names them; `--only a,b` narrows; `--base <ref>` sets the base), and
needs `RAD_VERIFY_TIMEOUT_SECONDS=1800` when run as a wave `Verify:` — the
default is 600 s.

The set lives as a literal (`RAD_SELF_PROTECTED_PATTERN`) in
`scripts/lib/plan-paths.sh`; changing it requires a reviewed commit — there is
deliberately no env var.

`scripts/lint-plan.sh` also runs two preflight advisories (#298, #299). Both warn
only — the exit code never changes, fenced code blocks are ignored, and a scan
that cannot run adds an ERROR rather than passing silently:

- `Tests to Write entry '<path>' is a directory — check-tests-present.sh requires a regular file`
  — a `Tests to Write` bullet resolves to an existing directory, which the test
  gate can never satisfy. A file, or a path that does not exist yet, is silent.
- `Task <N.M> says "<phrase>" but declares <k> doc file(s); also naming the same items: <paths>`
  — a task `What:` says "doc list(s)" or "to the list(s)", and a tracked `.md`
  file outside the task's `File:` paths and `## Files in Scope` shares a
  kebab-case token with every markdown file the task declares. At most 5 paths
  are listed; silent when the task declares no `.md`, no token is shared, or
  every match is already in scope.

### Wave-Lifecycle Hooks

OPTIONAL and backward-compatible — absent, `rad deliver` behaves exactly as
before. Operator-supplied scripts the deliver spine fires at fixed points in the
wave loop, for policy, notification, or observation.

```
RAD_HOOKS_DIR: <directory path>   # convention dir (default: scripts/hooks)
settings.hooks_dir: <same>        # .rad/config.yml; env wins when non-empty
```

Either value resolves relative to the repo root. A malformed value (empty in
config, a leading `-`, or a line break) stops `rad deliver` with exit 2 naming
the source; see [Settings](#settings) for precedence.

Drop an **executable** script into `<hooksDir>/<point>/`; hooks run in lexical
filename order. The spine fires six lifecycle points:

- **veto-capable** (`pre-wave`, `post-wave`) — a hook MAY abort or redirect the
  wave. **Fail-closed**: a crash, non-zero exit, empty stdout, or out-of-vocabulary
  token is treated as a veto resolving to `abort-user`.
- **observe-only** (`on-outcome`, `on-retry`, `on-error`, `wave-complete`) — a hook
  may only watch. **Fail-open**: a failure records a `hook-failed` event but NEVER
  vetoes and NEVER changes flow.

Veto outcomes reuse the frozen 7-outcome matrix vocabulary (`success | fail-tests
| fail-scope | fail-protocol | fail-timeout | no-changes | abort-user`) — a hook
cannot invent a new outcome. With no hooks dir the appended event sequence is
byte-for-byte identical to a run of the same RAD version without hooks (since #119
that sequence includes a `wave-started` before each agent run).

See `scripts/hooks/README.md` for the full invocation contract (argv positions,
`RAD_HOOK_*` env, stdout veto token, exit-code semantics, first-veto-wins).

### PR Labels

```
deliver PRs: rad:deliver
```

RAD status labels (mirrored onto the issue/PR by `scripts/rad-label.sh`, when a
target and `gh` are available — a fetch-free board layer; git branch tips remain
canonical):

```
rad:draft  rad:pending-review  rad:needs-revision  rad:rejected
rad:approved  rad:in-progress  rad:review  rad:done
```

Labels are created on first use. GitHub: Settings → Labels. GitLab: Project → Labels.

### Approval Rules

A plan is approved when the architect runs `/architect:rad-approve`, which appends an
`approved` event to `.agents/state/<feature>/events.jsonl` on its `rad/` branch
tip. That event is the **sole gate authority** — `/team:rad-deliver` gates on it via
the read-only `rad gate <feature> approved` query (see `docs/rad-cli.md`). There
is no plan PR. `/architect:rad-approve` also writes a `Status: approved` header to the plan
doc, but that header is a **display-only mirror** of the event, never the gate.
An `approved` event recorded during a `rad deliver` run stops that run
(`approval-changed`, exit 3); approvals change between runs, never within one (#158).
Approval requires:
- [ ] Architect review and approval (recorded on the work-branch tip)
- [ ] All files within declared agent scope (checked by /team:rad-review)
- [ ] Acceptance Criteria all covered by tasks (checked by /team:rad-review)
- [ ] No unresolved clarification markers (enforced by `rad approve`)
- [ ] Every high-risk path finding resolved or waived in `## Waivers` (waivers are frozen into the `approved` event)

The same `## Waivers` section also carries `- test-removal:<path>: <reason>` bullets,
consumed by the test-integrity guard in `scripts/check-scope.sh`: a test file that is
deleted, renamed away, or given a skip marker needs one.


### Other environment variables

Further `RAD_*` variables, each read where the table says. All are optional.

| Variable | Default | Effect | Where read |
|----------|---------|--------|------------|
| `RAD_REVIEW_AGENT_CMD` | unset | Command `rad review` runs the reviewer through; checked before `RAD_AGENT_CMD`, then `agent.command` in `.rad/config.yml`. | `harness/cli.js` (`REVIEW_AGENT_ENV_VARS`) |
| `RAD_REVIEW_TIMEOUT_SECONDS` | `600` | Wall-clock ceiling for one `rad review` run. A value that is not a positive integer is an error. | `harness/cli.js` (`reviewTimeoutMs`) |
| `RAD_EXERCISE_TIMEOUT_SECONDS` | `600` | Wall-clock ceiling for the exercise step. A value that is not a positive integer is an error. | `harness/exercise.js` (`readKnobs`) |
| `RAD_EXERCISE_BLOCKING` | unset (observe-only) | `1` or `true` makes the exercise step blocking; `0`, `false` or empty keeps it observe-only. Any other value is an error. | `harness/exercise.js` (`readKnobs`) |
| `RAD_FINDINGS_THRESHOLD` | `5` | Findings count at which a category is drafted into an insights plan. Parsed like `parseInt`; unset, `0`, negative or non-numeric falls back to the default. | `scripts/draft-insights-plan.sh` (`parse_threshold`) |
| `RAD_STALE_DAYS` | `90` | Age in days after which a latest ledger row is flagged `aged` in the `/rad-insights` Ledger Staleness section. A value that is not a positive integer is an error (exit 2). | `scripts/report-ledger-staleness.sh` |
| `RAD_REWORK_WINDOW_DAYS` | `14` | Days after a deliver merge in which later commits touching that merge's files count as rework. Parsed like `parseInt`; unset, `0`, negative or non-numeric falls back to the default. Information only: it never gates. | `harness/delivery-metrics.js` (`resolveWindowDays`) |
| `RAD_FINDINGS_FILE` | `.agents/findings.jsonl` | Findings log the insights drafter reads. A value starting with `-` or containing a newline exits 2. | `scripts/draft-insights-plan.sh` |
| `RAD_ARCHITECT_OVERRIDE` | unset | Architect identity (or identities) the approval-authenticity check uses instead of `roles.architect`. With neither set, the check fails closed. | `scripts/check-approval-integrity.sh` |
| `RAD_PLATFORM` | unset (detected) | Overrides `detect-platform.sh`. Anything other than `github` makes `fetch-provenance.sh` print `unsupported` and exit 3. | `scripts/fetch-provenance.sh`, `scripts/fetch-epic.sh` |
| `RAD_INVARIANTS_ROOT` | repo root | Directory the invariant registry's anchor paths resolve against. A value with control characters exits 2. | `scripts/lint-invariants.sh` |
| `RAD_SENSITIVE_CONTENT_PATTERNS` | unset (built-in table) | Extended regex that replaces the built-in sensitive-content table, reported under the single id `custom`. Empty or whitespace-only counts as unset; a leading `-`, a newline, or a regex that does not compile exits 2. See [Plan Lint — Sensitive Content](#plan-lint--sensitive-content). | `scripts/check-sensitive-content.sh` |
| `RAD_HOOK_*` | set per hook run | The `RAD_HOOK_*` variables a wave-lifecycle hook receives; see [`scripts/hooks/README.md`](../scripts/hooks/README.md). | `scripts/hooks/README.md` |
