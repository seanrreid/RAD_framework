# Daily Workflow

How the team uses RAD day-to-day. The full loop for any feature:

```
Anyone:     /team:rad-research [prd or issue]  ← once per project setup
Architect:  /architect:rad-design [slug]            ← once per project setup

Developer:  /team:rad-plan [feature]    ← cuts rad/[feature] branch, commits plan (no PR)
Architect:  /architect:rad-approve [feature] ← Gate 1: records approval on the branch tip (no PR)

Developer:  /team:rad-deliver [feature] ← runs `rad deliver`: waves on rad/[feature], opens the deliver PR
Developer:  /team:rad-review            ← self-review before requesting architect review
Architect:  [reviews deliver PR]   ← Gate 2: implementation approval
Architect:  [merges deliver PR]    ← plan doc + code reach the default branch; feature ships
```

> **Command names.** Claude Code namespaces RAD's commands by role:
> `/team:…` (`rad-plan`, `rad-research`, `rad-adopt`, `rad-deliver`,
> `rad-review`, `quality-review`, `accessibility-review`, `ui-integrity-review`), `/architect:…`
> (`rad-approve`, `rad-design`, `rad-epic-decompose`) and `/shared:…`
> (`rad-status`, `rad-insights`). Only `/kickoff` and `/wrap` are bare. In
> Codex the same steps are the `rad-*` skills in `.agents/skills/`.

There is one work branch per feature, `rad/[feature]`, cut from the default
branch and carried cradle-to-grave: it holds the plan doc, the recorded
approval, and the code, and it is the head of the single deliver PR. The
retired `plan/[feature]` and `deliver/[feature]` branches are no longer used.
There is no plan PR — the only PR is the deliver PR, which is what keeps
contributors off the protected default branch.

---

## Starting a new project

### Step 1: Install RAD

```bash
git clone https://github.com/seanrreid/RAD_framework /tmp/rad
bash /tmp/rad/install.sh --dir /path/to/your-project
```

This copies all commands, scripts, and directory structure into your project.
See [INSTALL.md](../INSTALL.md) for the full guide including post-install
platform setup and label creation.

Commit the installed files before proceeding:

```bash
git add .claude/ .codex/ .agents/ .rad/ ai/ scripts/ harness/ AGENTS.md CLAUDE.md
git commit -m "chore: install RAD framework"
```

**Set your agent.** `install.sh --yes` writes no agent, so `rad deliver` exits 2 until one is set. Set it with `install.sh --agent claude|codex`, or afterwards with `node harness/cli.js config init --agent-cmd "<cmd>" --force`. See [Choose your agent](../INSTALL.md#choose-your-agent).

### Step 2: Research

```
/team:rad-research [path-to-prd or issue-url]
```

Point it at your PRD, a GitHub/GitLab issue, or paste a spec inline.
It asks a few RAD-specific clarifying questions — team roles, platform,
domain sensitivity — and writes `.agents/research/[slug].md`.

Before writing the artifact it tries to **refute** the request — is it already
done, out of scope, missing context, or covered by another plan? The artifact
records the verdict as a `Disposition:` (`actionable` | `not-actionable` |
`insufficient-context` | `superseded`) plus `Disposition-Evidence:` (a citation,
the missing items, or the covering plan). An uncited or missing disposition is
treated as `actionable`.

### Step 3: Design

```
/architect:rad-design [slug]
```

Reads the research artifact and drafts the agent hierarchy to
`.agents/architecture/[slug].md` (`Status: draft`), then presents it inline and
asks to **approve / edit / cancel** — all in one invocation:
- **approve** — flips the status to `approved`, writes the agent sources to
  `.rad/agents/` (shipped) or `.rad/agents-internal/` (repo-internal, never
  shipped), and runs `rad generate`, which writes `.claude/agents/` and
  `.codex/agents/`, in the same run. No manual edit, no re-run.
- **edit** — adjust role assignments or scope boundaries; the draft is revised and
  shown again.
- **cancel** — leave it as a draft and stop; re-run `/architect:rad-design [slug]` later to
  resume.

(Editing `Status: approved` by hand still works — a pre-existing approved artifact
generates directly on the next invocation.)

Commit everything — the generated agents are the architecture:

```bash
git add .rad/agents/ .rad/agents-internal/ .claude/agents/ .codex/agents/ .agents/research/ .agents/architecture/ .rad/config.yml AGENTS.md CLAUDE.md
git commit -m "chore: initialize RAD agent architecture"
git push
```

---

## Planning a feature (developer or designer)

```
/team:rad-plan Add skeleton loading to the habit list
```

This will:
1. Spawn an Explore sub-agent to research the codebase within your role's scope,
   returning a bounded `RESEARCH_SUMMARY` (no raw file reads in your main context)
2. Generate a wave-structured plan from the summary, including `## Scope` and
   `## Acceptance Criteria` sections (each wave task's `Validate:` cites an `AC#N`)
3. Cut the `rad/[feature]` work branch from the default branch and record it in
   the plan doc's `Branch:` header field
4. Commit the plan to the `rad/[feature]` branch
5. Lint the plan — checks structure, wave limits, and context budget

No PR is opened, but `rad plan-open` pushes the `rad/<feature>` branch to origin; there is no local-only mode. Then wait. Do not run `/team:rad-deliver` until the architect runs
`/architect:rad-approve`, which records approval on the branch tip.

**Disposition check.** When a research artifact exists for the feature,
`/team:rad-plan` first runs `scripts/check-disposition.sh` on it. The check is
fail-open — a missing, unknown, or uncited `Disposition:` counts as `actionable` —
but a cited non-actionable disposition (`not-actionable`, `insufficient-context`,
`superseded`) makes `/team:rad-plan` refuse. To plan anyway, re-run with
`--override-disposition "<reason>"`; the reason is recorded as a
`Disposition-Override:` line in the plan header, so the architect sees it at
Gate 1. This adds no new gate.

**Choosing a planning tier.** For small, single-wave, low-risk work outside RAD's
own paths (`harness/`, `scripts/`, `.claude/`, `.agents/state/`), use
`/team:rad-plan --light`: a quick scope check replaces the full research and the plan is
condensed (`Tier: light` — at most 1 wave and 3 tasks, no high-risk path). Use
standard `/team:rad-plan` for everything else. Both tiers go through `/architect:rad-approve`.
`/team:rad-research` and `/architect:rad-design` run once per project, not per change — the
per-change cost is `/team:rad-plan` only.

**Starting from a playbook.** For a recurring change shape (an env knob, an
audit-only event), add `--playbook <kind>/<slug>[@<version>]`, e.g.
`/team:rad-plan --playbook env-knob/timeout-style "..."`. The plan starts from the
playbook's files and wave skeleton and pins it in a `Playbook:` header line, so
the architect approves the shape too. See [playbooks.md](playbooks.md).

---

## Adopting a pre-existing issue (developer, designer, or architect)

For work that existed before RAD was introduced:

```
/team:rad-adopt #42
/team:rad-adopt https://github.com/org/repo/issues/42
/team:rad-adopt "Fix login timeout not resetting on user activity"
```

This fetches the issue context (or uses your description), researches the
codebase, and generates a wave-structured plan — same format as `/team:rad-plan`.
An `## Issue Gaps` section captures assumptions made where the issue was vague.

The plan goes through `/architect:rad-approve` before execution, same as any other plan.
`/team:rad-adopt` runs the same disposition check as `/team:rad-plan` when a research
artifact exists, with the same `--override-disposition "<reason>"` escape hatch.
It also accepts `--playbook <kind>/<slug>[@<version>]` (see
[playbooks.md](playbooks.md)).

**What makes a good plan:**
- File references are real (architect will check)
- Steps are specific enough to execute without interpretation
- Wave structure is correct — independent tasks in the same wave
- Acceptance Criteria are concrete, and every wave task's `Validate:` cites an `AC#N`
- Non-goals are listed — they prevent scope creep during execution
- Out-of-scope dependencies are flagged, not worked around

**Vertical slices and mockups (both optional, advisory).** Prefer waves that each
land a testable end-to-end increment — one workflow's schema, service, API, and UI
together — over stack-ordered waves that defer all integration to the last wave;
`scripts/lint-plan.sh` warns (never blocks) when waves look stack-ordered, and pure
refactors or harness-internal work may stay horizontal. For features with a
user-visible surface, `/team:rad-research` can offer an HTML mockup saved under
`.agents/mockups/`; `/architect:rad-design` and `/team:rad-plan` then reference it, and the plan
lint warns if a referenced mockup is missing on disk.

**Consistency advisories (warnings only).** The plan lint also cross-checks tasks
against Acceptance Criteria and flags vague wording — none of these block:
- `task '<Task N.M: title>' cites no AC#` — every task should trace to a criterion
- `AC#n is cited by no task` — a criterion with no task delivering it
- `vague wording '<w>' in <location> — state a measurable outcome` — words from the
  lint's `VAGUE_WORDS` list (text inside code fences and backticks is ignored)

---

## Approving a plan (architect)

This is Gate 1. You're approving the *approach*, not the code. There is no
plan PR — the plan lives on its `rad/[feature]` branch.

```
/architect:rad-approve [feature]
```

Check:
- [ ] File references exist and are in the right domain
- [ ] Steps are specific enough — vague steps produce vague code
- [ ] Wave structure makes sense — nothing parallelized that has a dependency
- [ ] Acceptance Criteria are covered by the waves' `Validate:` citations
- [ ] All changes are within the contributor's agent scope
- [ ] Non-goals are realistic — they prevent the right things
- [ ] Out-of-scope dependencies are acknowledged

If something is wrong: ask the contributor to update the plan file on the
`rad/[feature]` branch and push, then re-review. When satisfied, `/architect:rad-approve`
records an `approved` event in `.agents/state/<feature>/events.jsonl` and
commits/pushes it to the `rad/[feature]` branch tip — never to the default
branch. The plan header's `Status:` is a display mirror. That recorded
approval is the gate that unblocks `/team:rad-deliver`.

A plan edited after delivery can be re-approved with the same verb: the plan
header's `Status:` (e.g. `complete`) is kept, and only the approval provenance
lines are updated (#228). For plans touching RAD's own machinery, add
`Verify: exec bash scripts/verify-all.sh` to the last wave and deliver with
`RAD_VERIFY_TIMEOUT_SECONDS=1800` (#236). Every non-light plan must declare a
last-wave `Verify:` command or `Verify: none (<reason>)`; approval is blocked
(`missing-verify`, not waivable) without one. `Tier: light` plans are exempt.

If the architect approved out-of-band (in chat, a meeting, etc.), a
non-architect can record it for them:

```
/architect:rad-approve [feature] --on-behalf-of "Sean Reid" --evidence "approved in #standup 2026-05-29"
```

This records `Approved-By` and `Recorded-By` separately so the proxy is auditable.

---

## Executing the plan (developer or designer)

```
/team:rad-deliver add-skeleton-loading
```

The skill (`/team:rad-deliver` in Claude Code, `$rad-deliver` in Codex) runs
`node harness/cli.js deliver <feature>`, and that one command does the whole
job:

1. **Gate.** It refuses unless an `approved` event is in the plan's event log at
   the `rad/[feature]` branch tip.
2. **Prepare.** It fetches, fast-forwards, and merges the default branch into
   `rad/[feature]` (it never rebases or force-pushes), then marks the plan in
   progress. It needs a reachable `origin`.
3. **Waves.** Each wave is one call to the agent configured as `agent:` in
   `.rad/config.yml` (e.g. `claude -p` or `codex exec`), in an isolated git
   worktree by default (opt out with `RAD_WORKTREE=0`). After each wave, a test
   gate checks the test files promised so far. Unpromised Tests-to-Write files
   get one end-of-run test wave.
4. **Finish.** It marks the plan `complete`, commits, pushes, labels `review`,
   and opens the single deliver PR from `rad/[feature]` to the default branch —
   carrying both the plan doc and the code.

Delivery needs `agent:` set (`rad config init --agent claude|codex`); without it
the command exits 2.

**Optional landing (off by default).** With `RAD_LAND=1` (or `settings.land: true`
in `.rad/config.yml`), step 4 runs `scripts/land.sh` instead of opening a PR for
a `Tier: light` plan that touches nothing under `.rad/`, `harness/` or `scripts/`:
it verifies, merges the base in, and pushes the tip to the default branch as a
fast-forward, then the run commits `record landed` and prints
`landed base=<sha> head=<sha>`. `land.sh` exit `3` (not eligible) falls back to
the normal deliver PR; any other failure stops the run `finish-failed`. If the
landed push succeeded but publishing the `landed` event did not, re-run
`rad deliver <feature>`. Details: [`harness-state-store.md`](harness-state-store.md).

**During execution:** retries, stop rules, the token budget, hooks and the
doom-loop breaker are harness behavior (`harness/spine.js`,
`harness/matrix.yaml`), not something you steer wave by wave. The run's record is
the event log, `.agents/state/[feature]/events.jsonl`. The skill reports the
exit code: `0` delivered, `1` failed, `2` usage or config problem, `3` needs a
decision. On exit 3 it stops and asks you; you answer, and it resumes with
`--resume --context "<your answer>"`. See [`rad deliver`](rad-cli.md#rad-deliver)
for the full lifecycle.

---

## Self-review before requesting architect review (developer)

```
/team:rad-review
```

Run this after `/team:rad-deliver` completes. It checks:
- All changed files were in the plan's scope
- Implementation matches the plan
- Every Acceptance Criterion has coverage
- Conventions from `AGENTS.md` (or `CLAUDE.md` if the project has no `AGENTS.md`) are followed
- All tests from the plan were written

Its report opens with a `### Digest` section — the ranked output of
`rad digest <feature>` (see `docs/rad-cli.md`), ahead of Scope; if the digest
fails, the failure is recorded there and the review continues. The checklist also
carries two advisory items: **Duplication** (new code that re-implements an
existing helper) and **Terminology drift** (new names for concepts the codebase
already names).

Fix any HIGH priority issues before requesting architect review.

**Behavioral exercise (Step 4c).** A standard plan may carry an optional
`## Exercise` section (`Launch:`, `Teardown:`, `Drive:`, and
`Observe (AC#N):` lines; a light plan omits it). When present, `/team:rad-review`
Step 4c runs `rad exercise <feature>` against the delivered branch and adds a
`### Behavioral Exercise` section to the report. Pass `--no-exercise` to skip it;
with no recipe it is skipped automatically. Findings are persisted as
`reviewer: "exercise"`, `category: "behavior"`, and the cycle record carries
`"exercise":{"ran":<bool>,"mode":...}`. `ran: false` means "not exercised"
(skipped or failed), not "nothing found". By default (`observe-only`) HIGH
exercise findings are advisory; with `RAD_EXERCISE_BLOCKING=1` they count as
blocking in this self-review only — the exercise never touches the approval gate.
The Codex `rad-review` skill reports the same section but persists nothing.
MEDIUM and LOW issues can be noted but don't block the PR.

---

## Reviewing the deliver PR (architect)

This is Gate 2. You're reviewing the *implementation*. This is the only PR in
the workflow — it brings both the plan doc and the code from `rad/[feature]`
onto the default branch in one reviewed merge.

**Read the review digest first.** On a deliver PR, the CI `deliver-integrity`
job appends the ranked `rad digest` output to its job summary (Actions → the
run → Summary): **Look here** lists what to inspect, highest-risk first (scope
violations, approval integrity, high-risk paths, self-protected paths, …), and
**Evidence** shows which checks passed or were unavailable. Run
`node harness/cli.js digest <feature>` locally for the same view. Its run items
(retries, stops, completion) come from the feature's event log.

Standard code review, plus RAD-specific checks:
- [ ] Review digest read (job summary) — every **Look here** item accounted for
- [ ] Self-review was run (check for `/team:rad-review` output in PR comments)
- [ ] All changes are within the plan's declared scope
- [ ] Digest run items look clean — no surprise retries or stops
- [ ] Tests are present and test behavior, not implementation

Merge when satisfied. The feature ships.

**Post-merge drift (advisory).** Later, `scripts/check-plan-convergence.sh
<feature> [--base <ref>]` reports whether the plan's in-scope files have changed
since the delivery commit — one `<sha7> <date> <author> <subject>` line per
later change, or `converged — …`. It is never a gate: exit `0` on a report, `2`
when the feature is not delivered (or bad usage / missing plan), `1` on a git
failure.

---

## When things go wrong

**A plan needs changes before approval:**
The contributor updates `.agents/plans/[feature].md` directly and pushes to
the `rad/[feature]` branch. The architect re-reviews and runs `/architect:rad-approve`
when satisfied.

**A /team:rad-deliver run fails (exit 1):**
The harness has already retried per its rules, so don't retry by hand. Tell the
architect (the deliver PR may not exist yet), with the `rad deliver: failed …`
line. The architect decides whether to update the plan on the `rad/[feature]`
branch or take over the blocked task; then re-run `/team:rad-deliver`.

**A /team:rad-deliver run needs a decision (exit 3):**
The skill stops and shows you the decision. Answer it, and the run resumes with
`--resume --context "<your answer>"`. See
[Resuming a stopped run](rad-cli.md#resuming-a-stopped-run).

**Out-of-scope dependency discovered mid-execution:**
Stop execution. Describe the dependency to the architect (comment on the
deliver PR if it is already open). The architect either expands the plan or
handles the dependency separately.

**A run stops partway:**
Each wave runs in its own agent call, so the calling session's context stays
small. The run's state lives in the event log, not in the session: after a fix,
re-run `/team:rad-deliver [feature]` from any session.

---

## /shared:rad-status — the team dashboard

```
/shared:rad-status
```

Run this at the start of any session to see:
- Which plans are pending architect approval
- Which plans are approved and ready to execute
- Which deliver PRs are open
- Recent execution history

Useful for the architect to see team progress without asking.

For a richer start-of-session ritual, run `/kickoff`: it reads `AGENTS.md` (or `CLAUDE.md`
if the project has no `AGENTS.md`),
guards against working on the default branch, and reports plans by status from
the `rad/` branch tips. At the end of a session, run `/wrap`: it records a
dated session note on the plan, publishes it with `rad wrap`, and flags
uncommitted work. `/wrap` never changes plan status; that comes from
`rad deliver`.

---

## /shared:rad-insights — review pattern analysis

```
/shared:rad-insights
```

Reads the accumulated findings from every `/team:rad-review` run and surfaces
patterns across cycles:
- Which finding categories keep recurring (security, error-handling, accessibility)
- Which files attract the most findings
- Whether HIGH findings per cycle are trending up or down over time
- What to address systematically vs. what was a one-off
- Post-merge rework rate per delivered feature (how many of its files needed a
  fix within `RAD_REWORK_WINDOW_DAYS`, default 14) and Gate-2 load (deliver-PR
  size and time from PR opened to merged), as trends — information only, with
  no thresholds
- Human corrections: four categories of human intervention (`reapproval`,
  `resume-answer`, `review-fix`, `post-deliver-fix`) with per-category counts and
  the top features. `--since YYYY-MM-DD` keeps rows dated on or after that day. A
  feature with no `pr-opened` event or no `rad/<feature>` branch is listed as
  unavailable, never counted as zero. It only reads — it never writes or gates

Optionally filter to a recent window:

```
/shared:rad-insights --since 2026-04-01
```

Run this periodically — monthly is a reasonable cadence, or after a stretch of
fast-paced delivery. Useful for both the architect (spotting architectural debt)
and developers (seeing where to invest in skill improvement).

Findings accumulate automatically as long as `/team:rad-review` is run on each
`rad/[feature]` branch before the deliver PR. No separate setup required.

### Reviewer Calibration

The report includes a **Reviewer Calibration** section: per reviewer, how many of
its findings were later confirmed, how many were false alarms, and how many are
unlabeled. A finding's verdict comes from an explicit `verdict` field that
`/team:rad-review` writes when a cycle verified or refuted it; older findings fall back
to keywords (a `false-alarm` category or "verified false" / "false alarm" → false
alarm; "verified real" or an uppercase `FIXED` → confirmed; anything else stays
unlabeled). Precision and false-alarm rate are shown only once a reviewer has at
least 5 labeled findings. A rising false-alarm rate is a signal to revise that
reviewer's prompt. Existing findings are not backfilled.

### File deficit signals

The report also names files that have repeatedly been hard for agents, from the
event log rather than the findings log: `opaqueAbstraction` (tasks blocked on the
code), `missingDocumentation` (tasks that failed before passing), and
`insufficientTesting` (waves that failed tests). Each needs 2 or more distinct
features before it shows up, and each comes with a suggested remedy: a boundary
note, a comment, or a characterization test. These are proxies. Treat a flagged
file as a legibility problem to fix with a comment, test, or clearer boundary, not
as code to avoid. The proxy definitions are in
[harness-and-framework.md](harness-and-framework.md#prompt-surfaces-as-a-feedback-loop-target).

### `rad forecast` in the planning flow

The same signals appear at plan time. `/team:rad-plan` (Step 4b) and `/team:rad-adopt`
(Step 6b) run `rad forecast <plan>` after the plan lint and print a line for each
declared path with history:

```
forecast: harness/spine.js — insufficientTesting in 2 feature(s) (hooks, insights-arc); consider ...
```

The forecast never blocks. If a path is flagged, consider adding the suggested
remedy as a task in the plan before you request approval. See
[rad-cli.md](rad-cli.md#rad-forecast) for output and exit codes.

### `--draft-plans`: turning recurring findings into a plan

```
/shared:rad-insights --draft-plans
```

Runs `scripts/draft-insights-plan.sh`, which collects every finding category at
or above `RAD_FINDINGS_THRESHOLD` (default 5) into **one** plan,
`.agents/plans/insights-proposals-<date>.md`, on a new
`rad/insights-proposals-<date>` branch (honors `RAD_BRANCH_PREFIX`). It commits only
the plan and does not push or approve it. A category that maps to a known
convention becomes an `AGENTS.md` Coding Conventions bullet task. An unmapped category
becomes a lint task with a co-located test fixture. Pass `--dry-run` to preview
without creating a branch or commit.

This is a **Gate-1 handoff, not an automation**. Every drafted task carries a
`[NEEDS CLARIFICATION]` marker, and `rad approve` refuses a plan with unresolved
markers. The plan can't be approved until you finish it: resolve each marker,
drop tasks you don't want, push the branch, and request approval as usual.

The script refuses (exit 1) on a dirty tracked tree, when the branch already exists
locally or on `origin`, when `origin` can't be checked, or when more than 15
categories qualify (the plan-lint task cap). It exits 2 on a missing findings log
or an unknown flag. It prints `nothing to draft` and exits 0 when no category
reaches the threshold.

#### Disposition ledger

`.agents/insights-ledger.jsonl` (override: `RAD_INSIGHTS_LEDGER`) is an
append-only record of what you decided about each category. One JSON row per line:
`{"category","disposition","date"}` plus optional `reason`, `ref`, `expires`;
`disposition` is `adopted`, `declined` or `deferred`.

- **Baseline rule.** The drafter counts only findings dated strictly after the
  category's latest ledger row. A category with no row counts every finding, and a
  missing or empty ledger leaves the drafter's output unchanged.
- **Declined skip.** A category whose latest row is `declined` and unexpired is
  skipped; the plan (or `nothing to draft`) says which category and why. Once
  `expires` passes, it is drafted again.
- **Malformed rows** make the drafter exit 2 naming the line.

Record a disposition with `scripts/record-insights-disposition.sh <category>
<adopted|declined|deferred> [--reason <text>] [--ref <text>] [--expires
<YYYY-MM-DD>]`, or at approval time with `rad approve <feature> --disposition
<category>:<disposition>[:<reason>]` (repeatable; all validated before the
approval is recorded). `scripts/check-ledger-append-only.sh` runs in
`verify-all.sh` and CI and fails any diff that edits or removes an existing row.

#### Ledger staleness

`/rad-insights` ends its ledger handling with a read-only `### Ledger Staleness`
section from `scripts/report-ledger-staleness.sh`. Only each category's latest row
is evaluated. An `adopted` row is flagged `recurred` when findings dated strictly
after it number at least `RAD_FINDINGS_THRESHOLD`, and `aged` when it is more than
`RAD_STALE_DAYS` days old (default 90). A `declined` or `deferred` row is flagged
`expired` when `expires` is today or earlier, `expiring` when `expires` falls within
the 14-day warning window, and `aged` when it has no `expires` and is more than
`RAD_STALE_DAYS` days old. A missing or empty ledger prints an empty-section message;
a malformed row exits 2 naming `file:line`. The script never writes a file.
