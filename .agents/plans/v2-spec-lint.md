# Plan: v2 spec lint and scrubbed environment (RAD v2 M1)
Created: 2026-12-07
Author: developer
Status: complete
Completed-At: 2026-12-08T19:06:17.607Z
Approved-By: sean@torchcodelab.com
Approved-At: 2026-12-08T19:05:38.621Z
Recorded-By: sean@torchcodelab.com
Branch: rad/v2-spec-lint
Source-Author: none (no source issue)
Source-Comments: none

## Context
The RAD v2 PRD (`docs/rad-v2-prd.md`, merged in #350) approves a front-loaded spec gated by a lint. Nothing under `v2/` exists yet. M1 builds the spec parser, the static lint (R3, R4, R5, R29), the executing lint stage (R6) and the scrubbed-environment helper it needs (R14), plus a thin `v2/bin/rad-lint`. The lint must pass the PRD itself, which today it cannot: the PRD lacks the `Assumptions` section R1/E2 require, and check C15 names paths outside `Frozen:`, which R29 forbids. This plan therefore makes a small, explicit amendment to the PRD (see Risks).

## Scope
| In scope | Out of scope |
|---|---|
| ESM package under `v2/` with no dependencies | Any edit to `harness/`, `scripts/`, `.rad/` (protected) |
| Spec parser for the real PRD format | End gate, approval, fingerprint, run snapshot (M2, M3) |
| Static lint: R3, R4, R5 (size), R29 (Frozen) | Runner, meter, ceilings, retries (M4) |
| Executing lint stage (R6) with injectable runner | `/rad` command and the draft step (M5) |
| Scrubbed-environment helper (R14) | Creating the pre-change worktree (caller supplies `cwd`) |
| `v2/bin/rad-lint` CLI, starter template | Edge-case-to-check coverage lint (not in PRD R3) |
| PRD amendment, v2 CI job | Detecting checks that match zero tests (follow-up) |

## Acceptance Criteria
1. [R3, E2, E3] `parseSpec(text)` reads the real PRD format into a structured object: header-style fields (`Intent`, `Non-goals`, `Scope`, `Deletes`, `Frozen`, `Budget`, `Size`, `Assumptions`, `Credentials`), `##` sections, `Rn.` rules, `En.` edge cases with optional `{category}` tags and `N/A {category}:` lines, and `Cn  [ids]: command` checks, each with id, text and line number. Bad input (empty string, non-string, CRLF, no sections) returns structured failures or an empty parse, never throws.
2. [R3, E2, E3] Static structure lint fails, naming rule ID and line, when: a required section is missing (including `Assumptions`), rule IDs are duplicated or there are zero rules, a rule has no check, a check cites no existing rule, or a check cites an unknown ID. `[all]` is not accepted as a citation.
3. [R4, E39] Lint fails naming the category when `{empty}`, `{missing}`, `{zero}` or `{non-array}` has neither a tagged edge case nor an `N/A {category}: <reason>` line.
4. [R5, E4, E5, E14, E26] Size is computed: `small` only if Scope is an explicit file list (no wildcards) of at most 5 files (Frozen files not counted), none a protected path, package manifest or lockfile, CI workflow, or schema/config file, with `Deletes` empty and no `Credentials` exception; otherwise `normal`. Empty Scope fails. A declared `Size` that disagrees with the computed one fails.
5. [R29, E37] A spec with no `Frozen:` list fails; a check command naming a path not covered by `Frozen:` fails (a directory with a trailing slash is covered when it lies inside a Frozen glob).
6. [R14, E25] `scrubbedEnv({ source, home })` returns a fresh object containing only allow-listed keys, with `HOME` set to the supplied throwaway dir; `GH_TOKEN`, `SSH_AUTH_SOCK`, API keys and any `*TOKEN*`/`*KEY*`/`*SECRET*` variable never appear; the source object is never mutated.
7. [R6, E6, E16, E17] The executing stage runs each check against the given pre-change `cwd` under the scrubbed env and fails any check that exits zero unless marked `Baseline: green` with a reason; a non-zero exit (including a crash) counts as red; no check runs if static lint failed.
8. `v2/bin/rad-lint <spec> [--exec] [--cwd <dir>]` prints `<spec>:<line>: <rule> <message>` per failure, exits 0 clean, 1 on lint failures, 2 on usage error or unreadable file; static-only by default, executing stage only with `--exec`; the file is committed mode 100755.
9. [R3, R4, R5, R6, R14, R29] The amended `docs/rad-v2-prd.md` passes the static lint with exit 0; the starter template parses with every required section present; test titles carry the `[Rn]`/`[En]` tags so each pattern in PRD checks C3, C4, C5, C6 and C10 matches at least one test.
10. A CI job runs `node --test v2/test/` on pull requests with no dependency install, and v2 declares no dependencies.

## Agent Scope
Research: one read-only Explore sub-agent call (8 of 10 searches). No architect-only agents were called. One out-of-scope dependency is flagged below (CI workflow edit).

## Files in Scope
| File | Lines | Change |
|------|-------|--------|
| v2/package.json | 1-8 | new: `"type":"module"`, private, `node --test` script, no deps |
| v2/src/spec.js | 1-120 | new: `parseSpec`, failure record helper |
| v2/src/paths.js | 1-50 | new: protected/manifest/CI/config matchers, path normalisation, wildcard and glob-cover helpers |
| v2/src/lint-static.js | 1-160 | new: R3, R4, R5 size, R29 |
| v2/src/exec.js | 1-110 | new: `scrubbedEnv`, `makeThrowawayHome`, `runChecks` (R6) |
| v2/src/cli.js | 1-70 | new: `main(argv, io)` orchestration and exit codes |
| v2/bin/rad-lint | 1-6 | new: thin wrapper, committed 100755 |
| v2/templates/spec.md | 1-50 | new: starter template |
| v2/test/spec.test.js | 1-110 | new: parser tests |
| v2/test/static.test.js | 1-200 | new: paths, drift test, R3/R4/R5/R29 tests |
| v2/test/exec.test.js | 1-150 | new: R14 and R6 tests |
| v2/test/cli.test.js | 1-100 | new: CLI, E16, dogfood, template, tag-coverage tests |
| v2/test/index.js | 1-14 | new: entry shim so the bare-directory form `node --test v2/test/` works on Node >=24 (which rejects a directory argument) as well as Node 20 |
| docs/rad-v2-prd.md | 19-24 | amend header: add `Assumptions: none` and `Credentials: none`; remove check C15 (it names paths outside `Frozen:`; dogfood moves to Done and Verify) |
| .github/workflows/ci.yml | 14-40 | add `v2-tests` job beside `harness-tests` (new lines appended after the job) |

## Program Design
Key signatures (all pure unless noted; each function under 40 lines):
```
spec.js        parseSpec(text) -> { fields, sections, rules[], edges[], checks[], na[], failures[] }
               failure(rule, line, message) -> { rule, line, message }
paths.js       normalisePath(p) -> string | null          // strips ./, rejects .. / absolute / backslash
               isProtected(p), isManifest(p), isCiFile(p), isConfigFile(p), hasWildcard(p)
               coveredBy(path, globs) -> boolean
lint-static.js lintStructure(spec), lintCategories(spec), computeSize(spec), lintSize(spec), lintFrozen(spec)
               lintStatic(spec) -> failure[]
exec.js        scrubbedEnv({ source = process.env, home }) -> object
               makeThrowawayHome() -> { dir, cleanup }    // impure
               runChecks(spec, { cwd, env, run, timeoutMs }) -> failure[]   // `run` injectable
cli.js         main(argv, io) -> exit code                // bin/rad-lint is a thin process.exit wrapper
```
Control flow: `main` reads the spec -> `parseSpec` -> `lintStatic` -> (only if clean and `--exec`) `scrubbedEnv` + `runChecks` -> print failures -> exit code.

File tree diff: adds `v2/{package.json, bin/rad-lint, src/{spec,paths,lint-static,exec,cli}.js, templates/spec.md, test/{spec,static,exec,cli}.test.js}`; edits `docs/rad-v2-prd.md`, `.github/workflows/ci.yml`.

Named constants (top of each file): `REQUIRED_SECTIONS`, `EDGE_CATEGORIES`, `SMALL_MAX_FILES = 5`, `ENV_ALLOW_LIST = ['PATH','LANG','LC_ALL','TMPDIR','TERM','USER']` plus `HOME` from the supplied dir, `CHECK_TIMEOUT_MS = 120000`, `EXIT_OK/EXIT_LINT/EXIT_USAGE = 0/1/2`, and the copied `SELF_PROTECTED_PATTERN` (verbatim from `scripts/lib/plan-paths.sh`, drift-tested).

Decision (architect, 2026-12-08): R5's force-normal set also includes v1's high-risk path pattern (`auth|payment|billing|migration|secret|credential|token`, from `scripts/lib/plan-paths.sh`), copied verbatim as a fifth class. PRD R5 lists only protected paths, package manifests/lockfiles, CI workflows and schema/config files; the high-risk pattern is the existing safety net and costs one regex. Task 2.2 implements it.

## Execution Notes

### Do Not Touch
- `harness/`, `scripts/`, `.rad/`, `.claude/` — protected; read for reference only, never edit. Do not refactor `buildChildEnv` (`harness/adapters/agent/command.js`) into a shared module.
- `docs/invariants.yaml` — validated against harness symbols by `lint-invariants.sh`; no new invariant entry in M1.
- `docs/rad-v2-prd.md` — except the one amendment in Task 4.1.

### Key Files
- `docs/rad-v2-prd.md` — the real fixture; build the parser against it, not an idealised grammar.
- `scripts/lib/plan-paths.sh` — source of `RAD_SELF_PROTECTED_PATTERN` (literal, non-configurable) to copy and drift-test.
- `harness/adapters/agent/command.js` — shape reference for the env allow-list (`ENV_ALLOW_LIST`, `buildChildEnv`).
- `.github/workflows/ci.yml` — `harness-tests` job (lines 14-33) is the model for the new job.

### Reminders
- v2 is ESM via `v2/package.json`; there is no root `package.json`. Node >=18, CI uses 20.
- Commit `v2/bin/rad-lint` as 100755 (`git update-index --chmod=+x`); the shell-safety lint does not scan it but C15/Verify invoke it directly.
- Tests resolve repo-root files (the PRD, `plan-paths.sh`) relative to `import.meta.url`, never the cwd.
- The drift test reads `scripts/lib/plan-paths.sh`; it must fail loudly (not skip) if the file or the pattern line is missing.
- Never swallow errors: every catch rethrows, returns a structured failure, or logs the reason.
- Env scrubbing does not stop reads by absolute path (PRD Q4 residual risk); the helper must not claim otherwise in comments.

## Wave Plan

### Wave 1 — parallel
Three independent modules with disjoint files.

#### Task 1.1: Spec parser and package manifest
File: v2/src/spec.js:1-120, v2/test/spec.test.js:1-110, v2/package.json:1-8
What: Create `v2/package.json` (ESM, private, `"test": "node --test"`, no deps). Implement `parseSpec` for the format in AC#1, including multi-line rules/edge cases (continuation lines indented), group header lines inside `## Rules` ignored, `{category}` tags and `N/A {category}:` lines, and header-style `Name:` fields. Return failures instead of throwing.
Validate: AC#1 — tests tagged `[R3][E2]`/`[R3][E3]`: empty string, non-string input, CRLF line endings, no sections, duplicate rule ID retained for the linter to flag, a rule spanning three lines, tag and N/A parsing, and a smoke parse of `docs/rad-v2-prd.md` (at least one rule, all rule IDs match `^R\d+$`; no hard-coded counts).

#### Task 1.2: Path matchers
File: v2/src/paths.js:1-50, v2/test/static.test.js:1-80
What: Implement `normalisePath` (strip `./`, reject `..`, absolute and backslash paths), `isProtected` using a JS copy of `RAD_SELF_PROTECTED_PATTERN`, `isManifest`, `isCiFile`, `isConfigFile`, `hasWildcard`, and `coveredBy(path, globs)` (a trailing-slash directory is covered by a glob that contains it). Add a drift test that parses the pattern out of `scripts/lib/plan-paths.sh` and asserts equality with the JS constant.
Validate: AC#4, AC#5 — tests tagged `[R5]`/`[R29]`: `harness/x.js`, `./harness/x.js`, `v2/../harness/x.js` (rejected), `/etc/passwd`, `.rad/config.yml`, `package.json`, `.github/workflows/ci.yml`, empty string, `v2/test/` against `v2/test/**`; drift test fails when the `.sh` pattern line is absent.

#### Task 1.3: Scrubbed environment helper
File: v2/src/exec.js:1-60, v2/test/exec.test.js:1-70
What: Implement `scrubbedEnv({ source, home })` as a pure function over a frozen allow-list, returning a fresh object with `HOME` set to `home`; throw a clear error when `home` is missing. Implement `makeThrowawayHome()` returning `{ dir, cleanup }` using `mkdtempSync`.
Validate: AC#6 — tests tagged `[R14][E25]`: a fake source holding `HOME`, `GH_TOKEN`, `SSH_AUTH_SOCK`, `ANTHROPIC_API_KEY`, `NPM_TOKEN`, `AWS_SECRET_ACCESS_KEY` yields none of them; `PATH`/`LANG` pass through; the source object is unchanged; empty source gives only `HOME`; missing `home` throws.

### Wave 2 — sequential
Depends on: Wave 1 complete. Both tasks edit `lint-static.js`.

#### Task 2.1: Structure and category lint (R3, R4)
File: v2/src/lint-static.js:1-80, v2/test/static.test.js:80-150
What: Implement `lintStructure` (required sections incl. `Assumptions`; unique rule IDs; at least one rule; every rule has a check; every check cites at least one existing rule; unknown cited IDs fail; `[all]` rejected) and `lintCategories` (every category tagged or N/A'd). Each failure carries rule, line and a message naming the offender.
Validate: AC#2, AC#3 — tests tagged `[R3][E2]`, `[R3][E3]`, `[R4][E39]`: missing `Assumptions`, zero rules, duplicate `R2`, rule without a check, check citing `R99`, check citing only `all`, each category missing in turn, an N/A line satisfying a category, an empty spec.

#### Task 2.2: Size and Frozen lint (R5, R29)
File: v2/src/lint-static.js:80-160, v2/test/static.test.js:150-200
What: Implement `computeSize` and `lintSize` per AC#4, `lintFrozen` per AC#5, and `lintStatic` combining all four lints. Resolve the high-risk question by the answer written at the marker above (default: include the v1 high-risk pattern as a fifth force-normal class).
Validate: AC#4, AC#5 — tests tagged `[R5][E4][E5][E14][E26]`, `[R29][E37]`: wildcard Scope, six files, five files with one Frozen not counted, each force-normal class in turn, a declared deletion, a `Credentials:` exception, empty Scope, declared `small` vs computed `normal`, missing `Frozen:`, a check path outside Frozen, a directory path inside a Frozen glob.

### Wave 3 — sequential
Depends on: Wave 2 complete. The CLI consumes the executing stage.

#### Task 3.1: Executing lint stage (R6)
File: v2/src/exec.js:60-110, v2/test/exec.test.js:70-150
What: Implement `runChecks(spec, { cwd, env, run, timeoutMs })`: run each check command through the injectable `run` (default: `spawnSync` with the scrubbed env, `cwd` and timeout); a zero exit fails with a message saying the check passes pre-change (and, when the command line contains `--test-name-pattern`, that it may match no tests); skip checks marked `Baseline: green` that carry a reason; a `Baseline: green` without a reason fails; non-zero (including a crash or timeout) counts as red.
Validate: AC#7 — tests tagged `[R6][E6][E17]` with a fake `run`: exit 0 fails, exit 1 passes, crash/timeout counts as red, `Baseline: green` with and without a reason, no checks (empty list), one real integration test using `node -e 'process.exit(1)'` in a temp dir with the scrubbed env.

#### Task 3.2: CLI and wrapper
File: v2/src/cli.js:1-70, v2/bin/rad-lint:1-6, v2/test/cli.test.js:1-60
What: Implement `main(argv, io)`: parse `<spec>`, `--exec`, `--cwd`; read the spec; run `lintStatic`; run `runChecks` only if static is clean and `--exec` was given; print failures as `<spec>:<line>: <rule> <message>`; return 0/1/2. `bin/rad-lint` is a `#!/usr/bin/env node` wrapper that calls `process.exit(await main(...))`. Set mode 100755.
Validate: AC#8 — tests tagged `[R6][E16]` and CLI tests: failing static lint never invokes the runner (fake spy), unreadable file and missing argument exit 2, clean spec exits 0, `--exec` without static failures invokes the runner, output format matches, `git ls-files -s v2/bin/rad-lint` shows 100755.

### Wave 4 — parallel
Depends on: Wave 3 complete.

#### Task 4.1: Starter template, PRD amendment and dogfood
File: v2/templates/spec.md:1-50, docs/rad-v2-prd.md:19-24, v2/test/cli.test.js:60-100, v2/test/index.js:1-14
What: Add the starter template from the PRD discussion (required sections, `Frozen:`, `Assumptions:`, `Credentials:`, example rule/edge/check lines). Amend the PRD header with `Assumptions: none` and `Credentials: none`, and remove check C15 (dogfood is covered by Done and Verify). Add tests: static lint of the PRD exits 0; the template parses with every required section; a scan of `v2/test/*.test.js` finds a title with each of the tags `R3`, `R4`, `R5`, `R6`, `R14`, `R29` so the PRD patterns for C3, C4, C5, C6 and C10 each match at least one test.
Validate: AC#9 — `rad-lint docs/rad-v2-prd.md` exits 0; the template parses; edge cases: a PRD copy with `Assumptions` removed fails (guards against a vacuous pass), a tag-less test file fails the tag scan.

#### Task 4.2: CI job
File: .github/workflows/ci.yml:14-40
What: Add a `v2-tests` job beside `harness-tests`: `ubuntu-latest`, `actions/checkout@v4`, `actions/setup-node@v4` with node 20, run `node --test v2/test/`. No `npm ci`, no dependency install.
Validate: AC#10 — the workflow parses (CI itself runs it on the deliver PR); `v2/package.json` has no `dependencies` or `devDependencies` keys (asserted in `spec.test.js`).

Verify: exec bash -c "node --test v2/test/ && node v2/bin/rad-lint docs/rad-v2-prd.md"

## Tests to Write
- [ ] Parser: empty, non-string, CRLF, multi-line items, tags, N/A lines, PRD smoke — v2/test/spec.test.js
- [ ] Paths and drift test against `plan-paths.sh` — v2/test/static.test.js
- [ ] R3, R4, R5, R29 lints and edge cases — v2/test/static.test.js
- [ ] R14 scrubbed env and R6 executing stage — v2/test/exec.test.js
- [ ] CLI exit codes, E16, dogfood, template, tag coverage — v2/test/cli.test.js

## Non-Goals
- No end gate, approval, fingerprint, run snapshot or event log (M2, M3).
- No runner, `rad meter`, ceilings, retries or `rad blocked` (M4); no `/rad` command or drafting (M5).
- No edit to `harness/`, `scripts/`, `.rad/` or `.claude/`; no refactor of the v1 env allow-list.
- No edge-case-to-check coverage lint (R3 does not require it) and no detection of checks that match zero tests (follow-up).
- No creation of the pre-change worktree: the caller supplies `cwd`.

## Out-of-Scope Dependencies
- `.github/workflows/ci.yml` is architect-owned CI wiring (see the `ci-wiring-orchestrator` scope). It is included in Files in Scope so that approving this plan approves the edit; strike Task 4.2 if you would rather wire CI separately.

## Risks
- **PRD amendment.** Task 4.1 edits the merged, approved PRD: two additive header fields (`Assumptions: none`, `Credentials: none`) and removal of C15. Rationale: the PRD must pass its own lint without special-casing, and C15 names `v2/bin/rad-lint` and the PRD file, both outside `Frozen: v2/test/**`. Coverage stays complete because C3, C4, C5 and C29-related checks still cover R3, R4, R5 and R29. `Credentials:` is a new field name chosen here (R14 says "a named credential exception" without a format).
- **Vacuous green.** `node --test --test-name-pattern=X` exits 0 when no test matches. The executing stage will correctly flag such a check as passing pre-change, and the message hints at it; a dedicated zero-match rule is a follow-up, not M1.
- **Arbitrary command execution.** `--exec` runs commands from the spec. The CLI defaults to static-only, the stage runs under the scrubbed env, and the harness (M4) is the intended caller. Env scrubbing does not stop reads by absolute path (PRD Q4).
- **Regex drift.** The protected-path pattern is a copy; the drift test fails if `plan-paths.sh` changes it.
- **Check timeout.** `CHECK_TIMEOUT_MS = 120000` is an unmeasured default.
- **File count.** 14 files is above the ~12 guideline, but five are tiny (manifest, wrapper, template, two small edits); splitting would add a second approval without isolating risk.
