# RAD v3 M4a: session launcher
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants the first half of the RAD v3 runner (PRD R10, R13, R14, R23): one command
that takes a started run (M3) and a prompt, creates an isolated workspace at the run snapshot, launches
exactly one headless model session in it with the PRD's tool set, scrubbed credentials, an explicit model
and the run's ceilings, watches it, and records what happened as events. It does not decide whether the
work is good (the M2 gate does, and M4c loops on it). The M4 spike (PRD Q4, Q9, Q11) fixed the shape:
the CLI's own flags give the exact tool set and a native dollar ceiling, dollars are only known when the
session ends, and the login needs the real HOME and USER. "Good" = a fake session in tests and one real
cheap session in the dogfood both end with a session-end event naming the outcome, the model and the
cost, and nothing the session does can touch the caller's repository.

Non-goals:
- The runtime prompt text, `rad meter`, `rad blocked` and the decision log (PRD R11, R12, R30, R38; M4b).
  The caller supplies the prompt as a file.
- Running the gate, retries, the no-progress stop, gate-result events, the review-queue cap and
  `rad-gate --run` (PRD R19, R21, R36, R37; M4c).
- Delivery and landing (PRD R20, R39; M5).
- A live token meter. The stream is read to the end here; M4b reads it as it arrives.
- Sandboxing the session's filesystem or network reads (PRD Q4, deferred).
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**, v3/bin/rad-run, v3/run.config.json
Deletes: none
Frozen: v3/test/**
Budget: default
Review budget: 500   # raised from the 400 default: config, budget lint, adapter and launcher share one test surface
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- Tests use a fake `claude` script named by `claudePath` in a test config; the real binary is exercised only
  by the dogfood run. The flags and stream shapes come from the M4 spike on claude 2.1.346 (PRD Q11).
- Runner settings live in v3/run.config.json until the switchover moves them into protected config. The
  model is named there and is never inherited from the CLI default (PRD R23).
- The run directory is `<runsRoot>/<repo name>-<hash>/<runId>/`, where the hash is the first 12 hex digits of the
  SHA-256 of the real path of the repository's git common directory. The workspace is a clone inside it. It must
  not be under a `.git` directory: the dogfood showed Claude Code refuses file edits inside `.git` paths as
  sensitive, so a workspace there can never be edited. The event log stays in the git common directory.
- `runsRoot` may be written `~/...`, which expands to the home directory when the config is loaded.
- `--allowedTools` is passed alongside `--tools` so the headless session may use the tools it has; it is a
  permission list, not the tool set (PRD Q9).
- PRD R13 and R23 say the enforcement mode, adapter and model are recorded in the run-start event. M3's
  run-start is written before any adapter is chosen, so they are recorded in a new session-start event, which
  this milestone adds and the PRD is amended to name.
- A `Budget:` value is `default`, or `$<amount>` and/or `<minutes> min` separated by `/` or `,`
  (for example `$5 / 30 min`); a missing part takes the size default.
Credentials: none

## Rules   (what must be true, never how)
Config and ceilings
R1.  THE runner config SHALL be loaded fail-closed from `v3/run.config.json` or the file named by
     `--config`. It SHALL have `claudePath` (an absolute path to an executable file), `model` (a non-empty
     string), `ceilings` with `small`, `normal` and `hardCap`, each holding `usd` (a positive number) and
     `minutes` (a positive integer), `timeOnly` (a boolean), and `runsRoot` (an absolute path, or one starting
     `~/`, with no `.git` path segment). IF the file is missing or unparsable, or any key is absent or of
     the wrong type, or `runsRoot` is relative or has a `.git` segment, THEN loading SHALL fail with an
     error naming it.
R2.  THE static lint SHALL fail unless `Budget:`, when present, is `default` or one or more parts, each
     `$<positive amount>` or `<positive integer> min`, separated by `/` or `,`, with at most one of each.
     IF the spec's size is `small` AND a part exceeds the small ceiling, OR the size is `normal` AND a part
     exceeds the hard cap, THEN lint SHALL fail. Exactly at a limit passes.
R3.  THE run's ceilings SHALL be resolved from the computed size, the spec's `Budget:` and the config: an
     absent value, `default`, or a missing part takes the size default.
Launch
R4.  WHEN `v3/bin/rad-run launch --spec <path> --prompt-file <file> [--run <id>] [--config <file>]` runs THE
     command SHALL find the run's `run-start` event (the named run, or the latest for the spec) and SHALL
     refuse `no-run` when there is none, and `already-launched` when the run already has a `session-start`
     event. IF the prompt file is unreadable or empty, or the config fails to load, THEN it SHALL exit 2
     before writing any event or creating any workspace.
R5.  THE launcher SHALL create the run workspace as a clone of the repository checked out at the run's
     snapshot commit on a new local branch `rad/<runId>`, inside the run directory under `runsRoot` (never
     inside a `.git` directory), with no remote. It SHALL
     NOT change the source repository's working tree, index, branches, refs or config, and SHALL push nothing.
R6.  THE session command line SHALL be built by one pure function as exactly: the configured `claudePath`,
     `-p` and the prompt text, `--model` and the configured model, `--output-format stream-json`,
     `--verbose`, `--restricted`, `--tools Bash,Read,Edit,Write`, `--allowedTools Bash,Read,Edit,Write`,
     `--strict-mcp-config`, `--disable-slash-commands`, `--no-session-persistence` and
     `--max-budget-usd <ceiling usd>`. The session SHALL run with the workspace as its working directory and
     its standard input closed.
R7.  THE session environment SHALL be built by one pure function from the caller's: only `PATH`, `HOME`,
     `USER`, `TMPDIR`, `LANG`, `LC_ALL` and `TERM` where present, plus `GIT_CONFIG_GLOBAL=/dev/null`,
     `GIT_CONFIG_NOSYSTEM=1`, `GIT_SSH_COMMAND=false` and `GH_CONFIG_DIR` set to an empty directory in the run
     directory. Every other variable of the caller SHALL be dropped (PRD R14).
R8.  THE launcher SHALL append a `session-start` event, holding the run id, the adapter name, the configured
     model, the ceilings and the enforcement mode (`native` or `time-only`), BEFORE starting the session. IF
     that append fails THEN nothing SHALL be started. IT SHALL append a `session-end` event on every path
     after the session was started, whatever the outcome. THE event log SHALL accept both new types.
Watching
R9.  THE stream summary function SHALL read the session's stdout lines and return: the model from the `init`
     event, the number of assistant turns, input, output, cache-creation and cache-read tokens summed over
     assistant messages, the cost in dollars and the result subtype and error flag from the `result` event,
     and the result text. Lines that are not JSON objects SHALL be skipped. The raw stream SHALL be saved in
     the run directory.
R10. THE outcome SHALL be exactly one of: `completed` (a `result` event with subtype `success`, not an error,
     and exit code 0); `over-budget` (subtype `error_max_budget_usd`); `timeout` (killed by the wall-clock
     ceiling); `session-error` (a `result` event that is an error for any other reason, including an
     `init` model that differs from the configured one or is missing); `no-result` (the stream ended
     without a `result` event). `completed` means the session ended, not that the work is good.
R11. WHEN elapsed time reaches the ceiling's minutes THE launcher SHALL terminate the session and every
     process it started, and the outcome SHALL be `timeout`. A session that exits first SHALL leave no
     timer or child process behind.
R12. THE `session-end` event SHALL hold the run id, the outcome, the model reported by the session, the turn
     and token counts, the cost in dollars (null when no `result` event arrived), the duration in
     milliseconds, the exit code, the result subtype and a short message.
R13. THE `launch` command SHALL print the `session-end` event as one JSON object and exit 0 when the outcome
     is `completed`, 1 for a refusal or any other outcome, and 2 for usage errors, an unreadable config or
     prompt, a failed workspace or event append, or any unexpected error. It SHALL NOT run the gate, retry,
     or deliver.
R14. WHEN the config selects `timeOnly` THE command line SHALL omit `--max-budget-usd` and the
     `session-start` event SHALL record enforcement `time-only`; otherwise it SHALL record `native`.

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the prompt file is empty or whitespace-only -> exit 2, no event, no workspace                (R4)
E2.  {missing} no `run-start` for the spec, or an unknown `--run` -> refused `no-run`                      (R4)
E3.  {missing} config unreadable, a key absent, an empty model, or a relative `claudePath` -> exit 2        (R1, R4)
E4.  {zero} `Budget: $0`, `0 min`, or a negative or non-numeric part -> lint fails                         (R2)
E5.  {non-array} config `ceilings` is an array or a string -> exit 2                                        (R1)
E6.  `Budget:` is `5 dollars`, repeats a part, or has an empty part -> lint fails                           (R2)
E7.  `small` spec above a small ceiling, or `normal` above the hard cap -> lint fails; at the limit passes  (R2)
E8.  `Budget:` absent, `default`, or only `$5` -> the missing part takes the size default                   (R3)
E9.  a second launch for the same run -> refused `already-launched`, nothing started                        (R4)
E10. the workspace is at the snapshot on `rad/<runId>`, has no remote, lies under `runsRoot` with no `.git`
     segment in its path, and the source repo is unchanged                                                  (R5)
E11. the command line equals the exact list, with the model and ceiling filled in, cwd the workspace        (R6)
E12. the caller holds GH_TOKEN, SSH_AUTH_SOCK, ANTHROPIC_API_KEY and AWS_SECRET_ACCESS_KEY -> the session
     sees none of them, and does see HOME, USER and PATH                                                    (R7)
E13. `session-start` is written before the session starts; a held log lock -> exit 2, nothing started      (R8)
E14. tokens are summed across assistant messages; cost and subtype come from the `result` event             (R9)
E15. non-JSON lines in the stream are skipped; the raw stream is saved unmodified                          (R9)
E16. a normal session -> outcome `completed`, exit 0                                                       (R10, R13)
E17. a `result` with subtype `error_max_budget_usd` -> `over-budget`, exit 1, cost recorded                 (R10)
E18. an auth failure (a `result` with is_error true and subtype `success`) -> `session-error`, exit 1       (R10)
E19. the session exits without a `result` event -> `no-result`, cost null                                  (R10, R12)
E20. `init` reports a different model, or none -> `session-error`                                          (R10)
E21. the session runs past the ceiling -> killed with its child processes, outcome `timeout`, exit 1        (R11)
E22. the session exits at once -> no timer or child left behind                                             (R11)
E23. a `session-end` event exists after completed, over-budget, timeout, error and no-result                (R8, R12)
E24. `timeOnly` config -> no `--max-budget-usd`, enforcement recorded `time-only`                           (R14)
E25. launch leaves the source repo's tree, index, branches and refs unchanged                               (R5, R13)
E26. the `claude` binary is not executable or does not exist -> exit 2, no event                            (R1, R4)
E27. `runsRoot` is relative, or has a `.git` path segment -> config fails to load, exit 2                   (R1, R4)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R2][E4] a zero budget fails lint', ...)`.
C1  [R1,R2,R3,E3,E4,E5,E6,E7,E8,E26,E27]: node --test --test-name-pattern='\[R1\]|\[R2\]|\[R3\]' v3/test/
C2  [R4,R5,E1,E2,E9,E10,E25]: node --test --test-name-pattern='\[R4\]|\[R5\]' v3/test/
C3  [R6,R7,R14,E11,E12,E24]: node --test --test-name-pattern='\[R6\]|\[R7\]|\[R14\]' v3/test/
C4  [R8,E13,E23]: node --test --test-name-pattern='\[R8\]' v3/test/
C5  [R9,R10,R12,E14,E15,E16,E17,E18,E19,E20]: node --test --test-name-pattern='\[R9\]|\[R10\]|\[R12\]' v3/test/
C6  [R11,R13,E21,E22]: node --test --test-name-pattern='\[R11\]|\[R13\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2
gate passes on this delivery within the review budget. `rad-run launch` runs one real session on a
trivial prompt in a scratch repository against the real `claude`, ends `completed`, records the model and
a cost under $0.10, the file the session was asked to create exists in the workspace, and the source
repository is unchanged.
