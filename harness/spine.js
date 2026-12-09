/**
 * The rad-deliver spine — deterministic control flow over the ports.
 *
 * `rad deliver` runs this: the deterministic steps (approval gate →
 * deliver-started → per-wave loop → post-checks → pr-opened) live in one pure
 * control-flow function. It mirrors the
 * `## rad-deliver as a harness spine` example in docs/harness-state-store.md.
 *
 * Everything probabilistic or side-effecting is INJECTED, so the function is
 * deterministic and unit-testable with zero real model / git / gh:
 *   - `runWave` — the MODEL boundary (async; given a wave, returns a result
 *                 `{ outcome, ... }`). The spine never calls a real model.
 *   - `sh`      — the Bash boundary (given a script path + args, returns
 *                 `{ status, ... }`; non-zero status = failure). Wraps the
 *                 existing scripts/check-*.sh + open-pr.sh guardrails, which are
 *                 CALLED, never modified.
 *   - `now`     — an injected clock returning an ISO timestamp. The spine never
 *                 calls Date.now()/new Date() directly.
 *   - `state`   — a StateStore (append/history/phase/plan/gate/...); `gate()` is
 *                 async.
 *   - `docs`    — an ArtifactStore (read/write).
 *
 * Every terminal path returns a STRUCTURED object the caller/tests inspect; the
 * spine never throws for an expected outcome and never calls process.exit. The
 * "what happens next" decision lives in the matrix (resolveOutcome), never in
 * inline retry arithmetic; the doom-loop breaker uses fingerprint().
 */

import { resolveOutcome } from './matrix.js';
import { fingerprint } from './fingerprint.js';
import { resumeFrom, totalUsage, findOrphanAttempts, priorAttemptState } from './events.js';
import { OUTCOME_VOCAB } from './hook-runner.js';
import { classifyStop } from './stops.js';

/** The fail-closed aborting outcome a veto resolves to when its token is somehow
 * not a member of the frozen vocabulary. Mirrors the runner's own fallback so an
 * invalid token NEVER reaches resolveOutcome (an unknown outcome throws in the
 * matrix). The runner already validates and falls back; we defend here too. */
const VETO_ABORT_OUTCOME = 'abort-user';

/** Validate a veto outcome against the frozen 7-outcome vocabulary BEFORE it
 * reaches resolveOutcome. Fail-closed: an unrecognized token becomes
 * 'abort-user' (which the matrix resolves to `abort`), never an unknown token. */
function safeVetoOutcome(outcome) {
  return OUTCOME_VOCAB.has(outcome) ? outcome : VETO_ABORT_OUTCOME;
}

/** Result fields copied onto `deliver-stopped` data when the terminal knows them. */
const STOP_CONTEXT_KEYS = ['wave', 'action', 'outcome'];

/**
 * The ONE exit for every post-`deliver-started` terminal (#77): append a single
 * audit-only `deliver-stopped` event classifying the stop, then return `result`
 * unchanged (a non-empty free-text `result.reason` is carried as `detail`).
 * classifyStop throws on an unknown shape; that throw is NOT caught —
 * an unclassifiable terminal is a harness bug and must surface, not be bucketed.
 * Classification runs before the append, so a throw appends nothing.
 */
function stopRun(result, { state, feature, now }) {
  const { class: cls, reason, decision } = classifyStop(result);
  const context = {};
  for (const key of STOP_CONTEXT_KEYS) {
    if (result[key] !== undefined && result[key] !== null) context[key] = result[key];
  }
  // The spine's free-text reason (#161) — omitted, never undefined, when absent,
  // so stops without one append byte-identical data.
  if (typeof result.reason === 'string' && result.reason !== '') context.detail = result.reason;
  state.append({
    feature,
    type: 'deliver-stopped',
    actor: 'harness',
    ts: now(),
    data: { class: cls, reason, decision, ...context },
  });
  return result;
}

/** Stop key a THROWING prepare port is converted to (fail-closed, never swallowed:
 * the thrown message becomes the stop's detail). */
const PREPARE_FAILED = 'prepare-failed';

/** Prepare-result fields copied onto the stop result for decision placeholders. */
const PREPARE_STOP_KEYS = ['base', 'branch'];

/**
 * Run the OPTIONAL prepare port (sync/merge/in-progress) once, before any wave.
 * Success appends the audit-only `run-prepared` with the port's data and
 * returns null; a failure (or a throw) returns the stop result for stopRun.
 */
async function runPrepare({ prepare, state, feature, now }) {
  let r;
  try {
    r = await prepare();
  } catch (err) {
    r = { ok: false, stopped: PREPARE_FAILED, detail: errorMessage(err) };
  }
  if (r && r.ok === true) {
    state.append({ feature, type: 'run-prepared', actor: 'harness', ts: now(), data: r.data });
    return null;
  }
  const result = { stopped: r?.stopped, ok: false, detail: r?.detail };
  // Carried as deliver-stopped `detail` by stopRun when non-empty.
  if (typeof r?.detail === 'string') result.reason = r.detail;
  for (const key of PREPARE_STOP_KEYS) {
    if (r?.[key] !== undefined && r[key] !== null) result[key] = r[key];
  }
  return result;
}

/** Stop key for a finish-port step that fails or THROWS (fail-closed, never
 * swallowed: the thrown message becomes the stop's detail). */
const FINISH_FAILED = 'finish-failed';

/** The post-check before which the finish port's `beforePr` runs. */
const FINISH_BEFORE_SCRIPT = 'open-pr.sh';

/** The opt-in landing script, run in place of `open-pr.sh` when `land` is on. */
const LAND_SCRIPT = 'scripts/land.sh';

/** land.sh exit codes (see its header): 0 landed, 3 not eligible (PR fallback). */
const LAND_EXIT_LANDED = 0;
const LAND_EXIT_NOT_ELIGIBLE = 3;

/** The final stdout line land.sh prints on success: full 40-hex shas only. */
const LANDED_LINE = /^landed base=([0-9a-f]{40}) head=([0-9a-f]{40})$/;

/** Base-branch wording used in the unparseable-success detail when unnamed. */
const DEFAULT_LAND_BASE = 'the default branch';

/**
 * Parse land.sh's stdout: the LAST non-empty line must be
 * `landed base=<40-hex> head=<40-hex>`. Returns `{ base, head }`, or null for
 * empty/garbled/short-sha/non-string output. Earlier lines are ignored.
 */
export function parseLandedLine(stdout) {
  if (typeof stdout !== 'string') return null;
  const lines = stdout.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const match = LANDED_LINE.exec(lines[lines.length - 1] ?? '');
  return match ? { base: match[1], head: match[2] } : null;
}

/**
 * Run ONE finish-port step (`beforePr` or `afterPr`). Returns null on
 * `{ ok: true }`; otherwise (ok:false, a malformed result, or a throw) returns
 * the failure `{ detail }`. Never appends — the caller decides what is recorded.
 */
async function runFinishStep(step) {
  let r;
  try {
    r = await step();
  } catch (err) {
    return { detail: errorMessage(err) };
  }
  if (r && r.ok === true) return null;
  return { detail: typeof r?.detail === 'string' ? r.detail : undefined };
}

/** Neutral approval-integrity port. The default injected `approvalIntact`:
 * always intact, so omitting it changes nothing (the between-wave re-check then
 * reduces to re-running the approved gate). */
const ALWAYS_INTACT = () => ({ ok: true });

/** Render a thrown value's message for a stop reason. */
function errorMessage(err) {
  return err && err.message ? err.message : String(err);
}

/** Stop reason when an `approved` event lands inside the current run (#158). */
const APPROVED_DURING_RUN_REASON =
  'an approved event was recorded during this run (re-approval must happen between runs, not within one)';

/**
 * The `approved` events recorded after the LATEST `deliver-started` — i.e.
 * inside the current run. Pure; [] for non-array input or no deliver-started;
 * never throws. Approval changes happen BETWEEN runs: a wave agent sharing the
 * architect's git identity can record an approval mid-run (#158), and the run
 * must refuse to act on it. The event is never removed — it stays as evidence.
 */
export function approvedDuringRun(history) {
  if (!Array.isArray(history)) return [];
  let start = -1;
  history.forEach((e, i) => {
    if (e && e.type === 'deliver-started') start = i;
  });
  if (start < 0) return [];
  return history.slice(start + 1).filter((e) => e && e.type === 'approved');
}

/**
 * Between-wave approval re-check (#77): does the approval this run started
 * under still hold? Re-runs the `approved` gate, then the injected
 * `approvalIntact` port. FAIL-CLOSED: a port that throws, or returns anything
 * but `{ ok: true }`, is NOT intact. Returns null when approval holds, else a
 * reason string for the `approval-changed` stop.
 */
async function approvalChangeReason({ state, feature, approvalIntact }) {
  // Checked FIRST: the gate below reads the LATEST approval, which a mid-run
  // approval would satisfy — so a run-scoped approval must stop before it (#158).
  if (approvedDuringRun(state.history(feature)).length > 0) return APPROVED_DURING_RUN_REASON;
  const g = await state.gate(feature, 'approved');
  if (!g.passed) return `approved gate no longer passes: ${g.reason}`;
  let intact;
  try {
    intact = await approvalIntact();
  } catch (err) {
    return `approvalIntact threw: ${errorMessage(err)}`;
  }
  if (!intact || intact.ok !== true) {
    return `approval not intact: ${(intact && intact.reason) || 'no reason given'}`;
  }
  return null;
}

/**
 * Append the audit-only `run-resumed` event (resume-with-operator-context):
 * records the operator's context and the stop it resumes from. Only the stop's
 * identifying fields are recorded — `wave` only when the stop carried one.
 */
function appendRunResumed({ state, feature, now, resume }) {
  const { class: cls, reason, wave } = resume.stop;
  const stop = { class: cls, reason };
  if (wave !== undefined && wave !== null) stop.wave = wave;
  state.append({
    feature,
    type: 'run-resumed',
    actor: 'harness',
    recordedBy: resume.recordedBy,
    ts: now(),
    data: { context: resume.context, recordedBy: resume.recordedBy, stop },
  });
}

/** The one wave-attempt outcome the failed-attempt cap does NOT count. */
const SUCCESS_OUTCOME = 'success';

/**
 * Count non-success `wave-attempt` events since the latest `deliver-stopped`
 * (or from log start when there is none), across ALL waves. Pure. A stop resets
 * the count, so a re-run after a stop gets a fresh failed-attempt budget.
 *
 * @param {Array<{ type: string, data?: { outcome?: string } }>} history
 * @returns {number}
 */
export function failedAttemptsSinceStop(history) {
  let failed = 0;
  for (const event of history) {
    if (event.type === 'deliver-stopped') failed = 0;
    else if (event.type === 'wave-attempt' && event.data?.outcome !== SUCCESS_OUTCOME) failed += 1;
  }
  return failed;
}

/** The cap is on only for a positive integer; null/0/negative/non-integer = off. */
function capEnabled(cap) {
  return Number.isInteger(cap) && cap > 0;
}

/** Bounded attempt budget per wave — the hard ceiling. The doom-loop breaker is
 * the early exit; this cap only bites when every attempt fails *differently*. */
const MAX_ATTEMPTS = 3;

/** Reason stamped on the synthetic wave-attempt and the wave-failed a resume
 * appends when it converges an orphan (a `wave-started` whose attempt never
 * recorded a `wave-attempt` — the process died mid-agent, issue #119). */
const ORPHAN_REASON = 'orphaned';

/** The EXISTING outcome an orphan converges to. The matrix routes it to
 * `surface`: a crashed attempt is handed to the operator, never silently
 * retried (its in-flight work and token spend are unrecoverable). */
const ORPHAN_OUTCOME = 'fail-timeout';

/** Matrix actions whose attempt is fingerprinted for the doom-loop breaker. */
const FINGERPRINTED_ACTIONS = new Set(['retry', 'revision']);

/** The executing verification gate: runs a plan-declared command and reads its
 * REAL exit code. Distinct from check-tests-present.sh (file presence) by
 * design — neither replaces the other (issue #91). */
const VERIFY_SCRIPT = 'scripts/check-verify.sh';

/** Exit code check-verify.sh RESERVES for "the declared command exceeded its
 * timeout and was killed". It maps to the EXISTING `fail-timeout` outcome
 * (matrix action `surface`), never `fail-tests` (`revision`): a retry cannot fix
 * a hang, so a wedged command must surface rather than burn the attempt budget.
 * Kept in lockstep with VERIFY_TIMEOUT_STATUS in scripts/check-verify.sh. */
const VERIFY_TIMEOUT_STATUS = 124;

/** The scope guardrail, also run per wave (#77) after an advancing outcome so
 * an out-of-scope edit stops the run AT the wave that made it, not after every
 * later wave has built on it. The end post-check (POST_CHECKS) is kept. */
const SCOPE_SCRIPT = 'scripts/check-scope.sh';

/** The EXISTING outcome a failed per-wave scope check demotes to (matrix `abort`). */
const SCOPE_FAIL_OUTCOME = 'fail-scope';

/**
 * Per-wave scope gate: run check-scope.sh through the `sh` port (the same call
 * shape as the end post-check). Returns null when it passes — the caller then
 * appends NOTHING extra — else the demotion `{ outcome, gateOutput, gated }`,
 * with gate-derived fingerprint fields only (mirroring the Verify demotion).
 */
function scopeDemotion(sh, feature) {
  const scope = sh(SCOPE_SCRIPT, feature);
  if (scope.status === 0) return null;
  return {
    outcome: SCOPE_FAIL_OUTCOME,
    gateOutput: scope.stdout ?? '',
    gated: {
      outcome: SCOPE_FAIL_OUTCOME,
      gateStatus: scope.status,
      categories: ['check-scope'],
      summary: `check-scope gate failed (status ${scope.status})`,
    },
  };
}

/** Reads the remote default branch's tip sha (via the `sh` port; the CLI maps it
 * to `default-tip.sh origin <base>`). Read immediately before and after every
 * runWave when `pushGuard` is on, so a wave that pushed to the default branch is
 * caught at the attempt that did it. */
const PUSH_GUARD_SCRIPT = 'scripts/default-tip.sh';

/** The EXISTING outcome a moved default tip demotes to (matrix `abort`): a push
 * to the default branch is a protocol violation, never a retryable failure. */
const PUSH_GUARD_OUTCOME = 'fail-protocol';

/**
 * Push guard: compare the default-tip reads taken around runWave. Returns null
 * when the tip did not move OR either read failed (the caller records the
 * unavailability as audit, never demotes on it), else the demotion
 * `{ outcome, gateOutput, gated }` with gate-derived fingerprint fields only.
 */
function pushGuardDemotion(before, after) {
  if (before.status !== 0 || after.status !== 0) return null;
  if ((before.stdout ?? '').trim() === (after.stdout ?? '').trim()) return null;
  return {
    outcome: PUSH_GUARD_OUTCOME,
    gateOutput: '',
    gated: {
      outcome: PUSH_GUARD_OUTCOME,
      gateStatus: 1,
      categories: ['push-guard'],
      summary: 'default branch tip moved during the wave',
    },
  };
}

/** Append the audit-only `push-check-unavailable` when either tip read failed;
 * carries the first non-zero status. A no-op when both reads succeeded. */
function recordPushCheckUnavailable({ state, feature, now, wave, attempt, before, after }) {
  const status = before.status !== 0 ? before.status : after.status;
  if (status === 0) return;
  state.append({
    feature,
    type: 'push-check-unavailable',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, attempt, status },
  });
}

/** Post-check guardrails, run in order after all waves. The test-PRESENCE gate
 * now runs per-wave, so check-tests-present is no longer an end post-check —
 * only scope + PR remain. With `testsByWave` supplied, the per-wave gate is
 * SCOPED: after wave k it checks only the union of test files promised by plan
 * waves n <= k, so a promised-but-absent file blocks AT the wave that promised
 * it while a file a LATER wave promises cannot fail an earlier one. Without
 * `testsByWave` it checks every promised file (the script's own default). */
const POST_CHECKS = ['check-scope.sh', 'open-pr.sh'];

/** The test-presence gate script, run per-wave and once on resume. */
const TESTS_PRESENT_SCRIPT = 'scripts/check-tests-present.sh';

/** The status a SKIPPED presence check reports: an empty promised set has
 * nothing to check, so it proceeds exactly as a passing gate would. */
const PRESENCE_SKIPPED = Object.freeze({ status: 0, skipped: true });

/** De-duplicated, stable-ordered (wave order, then listed order) union of the
 * test paths promised by the plan waves whose number satisfies `include`. A
 * wave absent from the map (or mapped to a non-array) promises nothing. */
function promisedUnion(testsByWave, waves, include) {
  const seen = new Set();
  for (const wave of waves) {
    if (!include(wave.n)) continue;
    const paths = testsByWave[wave.n];
    if (!Array.isArray(paths)) continue;
    for (const path of paths) seen.add(path);
  }
  return [...seen];
}

/** Union of the test paths promised by plan waves with n <= k. */
export function promisedUpTo(testsByWave, waves, k) {
  return promisedUnion(testsByWave, waves, (n) => n <= k);
}

/** Run the test-presence gate. Absent `testsByWave` (null) → exactly today's
 * call, `sh(script, feature)`. Supplied → check only `promised`; an EMPTY set
 * skips the script (no sh call) and reports a pass. A script that runs and
 * returns non-zero is returned as-is so the caller fails closed. */
function presenceGate({ sh, feature, testsByWave, promised }) {
  if (testsByWave == null) return sh(TESTS_PRESENT_SCRIPT, feature);
  if (promised.length === 0) return PRESENCE_SKIPPED;
  return sh(TESTS_PRESENT_SCRIPT, promised);
}

/** The `kind` of the synthetic end-of-run test wave (N+1). */
const TEST_WAVE_KIND = 'tests';

/** The test paths the synthetic test wave was built to write (its tasks' files). */
function testWavePaths(wave) {
  return wave.tasks.flatMap((task) => task.files);
}

/** The per-wave presence gate for `wave`. A plan wave checks the union promised
 * by plan waves n <= wave.n (scoped form) when `testsByWave` is supplied, else
 * today's call. The synthetic test wave ALWAYS uses the scoped form: the plan's
 * full promised union (when known) plus the paths it was built to write. */
function wavePresenceGate({ sh, feature, testsByWave, waves, wave }) {
  if (wave.kind === TEST_WAVE_KIND) {
    const planned = testsByWave == null ? [] : promisedUpTo(testsByWave, waves, wave.n);
    return sh(TESTS_PRESENT_SCRIPT, [...new Set([...planned, ...testWavePaths(wave)])]);
  }
  const promised = testsByWave == null ? null : promisedUpTo(testsByWave, waves, wave.n);
  return presenceGate({ sh, feature, testsByWave, promised });
}

/** One synthetic task per missing test path (read by buildWavePrompt). */
function testTask(path) {
  return {
    title: `Write ${path}`,
    files: [path],
    what: `Write the test file ${path} listed in the plan's Tests to Write.`,
    validate: `${path} exists`,
  };
}

/** The synthetic end-of-run test wave: number N+1 (N = highest plan wave n, 0
 * for an empty plan), sequential, kind 'tests', one task per missing path. */
export function buildTestWave(waves, paths) {
  const n = waves.reduce((max, wave) => Math.max(max, wave.n), 0) + 1;
  return { n, type: 'sequential', kind: TEST_WAVE_KIND, tasks: paths.map(testTask) };
}

/** Stop key when Tests-to-Write files are still missing after the test wave. */
const TESTS_MISSING = 'tests-missing';

/** Call the testWave `missing` port FAIL-CLOSED: a throw or a non-array result
 * becomes `{ error }` (the caller stops on it), never an empty "nothing missing". */
function missingTests(testWave) {
  let missing;
  try {
    missing = testWave.missing(testWave.paths);
  } catch (err) {
    return { error: `testWave.missing threw: ${errorMessage(err)}` };
  }
  if (!Array.isArray(missing)) return { error: 'testWave.missing returned a non-array' };
  return { missing };
}

/** Stop as `tests-missing`. `detail` fills the decision's `{detail}`; `reason`
 * is carried onto the deliver-stopped event as its `detail` by stopRun. */
function testsMissingStop(detail, loop) {
  return stopRun({ stopped: TESTS_MISSING, ok: false, detail, reason: detail }, loop.stopCtx);
}

/**
 * End-of-run test wave + final guard. Runs the synthetic wave N+1 through the
 * SAME per-wave body when Tests-to-Write files are missing and N+1 has not
 * already completed (at most once), then re-checks: anything still missing (or a
 * failing `missing` port) stops the run as `tests-missing`. Returns the stop
 * result, or null when every listed test file exists.
 */
async function runTestWaveAndGuard(testWave, loop) {
  const before = missingTests(testWave);
  if (before.error) return testsMissingStop(before.error, loop);
  if (before.missing.length > 0) {
    const wave = buildTestWave(loop.waves, before.missing);
    if (!loop.completed.has(wave.n)) {
      const stop = await runOneWave(wave, loop);
      if (stop) return stop;
    }
  }
  const still = missingTests(testWave);
  if (still.error) return testsMissingStop(still.error, loop);
  if (still.missing.length > 0) {
    return testsMissingStop(still.missing.join(', '), loop);
  }
  return null;
}

/** Neutral no-op hook runner. The default injected `runHooks`: returns the same
 * empty result an absent hooks dir produces, so wiring hooks into the spine
 * changes NOTHING when no hooks are configured (AC#1 — backward compat). */
const NOOP_HOOKS = () => ({ ran: [], veto: null, failures: [] });

/** Neutral no-op hook pre-flight. The default injected `hookPreflight`: does
 * nothing. With no hooks dir there is nothing to validate, so omitting a real
 * pre-flight is exactly today's behavior (AC#1 — absent dir changes nothing). */
const NOOP_PREFLIGHT = () => {};

/**
 * Fire the hook runner at one lifecycle point and record what it observed.
 *
 * OBSERVE-ONLY (this wave): every hook that ran becomes a `hook-observed` event;
 * every failure becomes a `hook-failed` event. Neither alters wave flow — observe
 * is fail-open by construction (we only append events). The veto reroute is
 * Wave 3; the result's `veto` is intentionally NOT routed into resolveOutcome
 * here. See TODO(wave3) at the call seam.
 *
 * @param {Function} runHooks - injected runner: (point, ctx) => { ran, veto, failures }
 * @param {string} point - lifecycle point name
 * @param {Object} ctx - { feature, wave, outcome }
 * @param {Object} args - { state, feature, now } for event stamping
 * @returns {{ ran: Array, veto: (Object|null), failures: Array }} the runner result (unrouted)
 */
function fireHooks(runHooks, point, ctx, { state, feature, now }) {
  const res = runHooks(point, ctx) || { ran: [], veto: null, failures: [] };
  for (const entry of res.ran || []) {
    state.append({
      feature,
      type: 'hook-observed',
      actor: 'harness',
      ts: now(),
      data: { point, hook: entry.hook, outcome: entry.outcome, source: 'hook' },
    });
  }
  for (const failure of res.failures || []) {
    state.append({
      feature,
      type: 'hook-failed',
      actor: 'harness',
      ts: now(),
      data: { point, hook: failure.hook, outcome: failure.reason, source: 'hook' },
    });
  }
  return res;
}

/** Task statuses the wave contract treats as passing. Mirrors the passing set in
 * adapters/agent/contract.js resultToOutcome — restated here rather than
 * imported so the spine keeps its no-adapter-dependency layering. */
const PASSING_TASK_STATUSES = new Set(['complete', 'done_with_concerns']);

/**
 * The first task the agent reported as NOT passing — the one that blocked the
 * wave. `tasks` is an OPTIONAL contract field, so an adapter that reported none
 * (and a demotion where every reported task passed but a gate failed) yields
 * null and the retry prompt simply carries no task line.
 *
 * @param {unknown} tasks - the wave result's optional per-task records
 * @returns {{ title: string, status: string, error: string } | null}
 */
function blockingTask(tasks) {
  if (!Array.isArray(tasks)) return null;
  const t = tasks.find((task) => task && !PASSING_TASK_STATUSES.has(task.status));
  return t ? { title: t.title, status: t.status, error: t.error } : null;
}

/**
 * Capture the failing attempt as `priorFailure` context for the NEXT attempt
 * (issue #90: today every retry rebuilds an identical prompt, so a retry differs
 * from its predecessor only by model nondeterminism).
 *
 * FAIL-OPEN, deliberately. CLAUDE.md's default is fail-closed, but that rule
 * governs GATE and CHECK boundaries; this is prompt enrichment and decides
 * nothing. A capture failure therefore RECORDS its reason with context (a
 * `capture-failed` event carrying wave, attempt, and the error message) and
 * degrades to the priorFailure-absent prompt — today's behavior. It never
 * blocks, fails, or retries the wave: losing the enrichment must never be worse
 * than never having had it. The error is recorded, never swallowed.
 *
 * @param {Object} args
 * @param {number} args.attempt - the 1-based attempt that just failed
 * @param {string} args.outcome - the matrix outcome that failed
 * @param {string} args.output - the failing gate's captured stdout ('' when none)
 * @param {Object} args.result - the raw runWave result (for its optional tasks)
 * @param {Object} args.wave - the wave descriptor (for event context)
 * @param {Object} args.state - StateStore, for the degrade record
 * @param {string} args.feature
 * @param {() => string} args.now
 * @returns {Object|null} the capture, or null when it degraded
 */
function capturePriorFailure({ attempt, outcome, output, result, wave, state, feature, now }) {
  try {
    return {
      attempt,
      outcome,
      task: blockingTask(result.tasks),
      // '' → undefined so the renderer's truthiness check (never key presence)
      // omits an empty excerpt instead of rendering an empty code fence.
      excerpt: output || undefined,
    };
  } catch (err) {
    state.append({
      feature,
      type: 'capture-failed',
      actor: 'harness',
      ts: now(),
      data: {
        wave: wave.n,
        attempt,
        outcome,
        what: 'prior-failure',
        reason: err && err.message ? err.message : String(err),
      },
    });
    return null;
  }
}

/** A model id is declared only when it is a non-empty string; otherwise null. */
function declaredModel(value) {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Record that attempt `attempt` of `wave` is about to run the agent. Appended
 * AFTER the pre-wave hooks pass (a vetoed attempt never ran) and immediately
 * BEFORE runWave, so a crash mid-agent leaves a `wave-started` with no matching
 * `wave-attempt` — the orphan a later resume converges. `model` is spread only
 * when one is declared — the plan's `Model:` map (`waveModels`, keyed by wave
 * number) wins over a descriptor-level `wave.model` — so the key is absent
 * otherwise. An empty-string or non-string value counts as undeclared.
 * `capabilities` (the wave's effective classes) is spread only for a wave
 * present in `waveCapabilities` (constrained waves only), so an unconstrained
 * wave's event is byte-identical to before capabilities existed.
 */
function appendWaveStarted({ state, feature, now, wave, attempt, waveModels, waveCapabilities }) {
  const declared = declaredModel(waveModels[wave.n]) ?? declaredModel(wave.model);
  const model = declared ? { model: declared } : {};
  const effective = waveCapabilities[wave.n];
  const capabilities = Array.isArray(effective) ? { capabilities: [...effective] } : {};
  const kind = wave.kind ? { kind: wave.kind } : {};
  state.append({
    feature,
    type: 'wave-started',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, attempt, ...model, ...capabilities, ...kind },
  });
}

/**
 * The model actually applied to `wave`: the same precedence as
 * appendWaveStarted (plan `Model:` map, then `wave.model`), falling back to the
 * run default `agent.model`. Undefined when the adapter applies no model
 * (`agent.modelApplies` false) or none is set, so the caller omits the key.
 */
function appliedModel(agent, waveModels, wave) {
  if (!agent.modelApplies) return undefined;
  return declaredModel(waveModels[wave.n]) ?? declaredModel(wave.model) ?? declaredModel(agent.model) ?? undefined;
}

/** `{ agent: { adapter, model? } }` when the run carries agent identity, else `{}`. */
function agentTag(agent, waveModels, wave) {
  if (!agent) return {};
  const model = appliedModel(agent, waveModels, wave);
  return { agent: { adapter: agent.adapter, ...(model ? { model } : {}) } };
}

/** True when the agent result carries at least one permission denial. */
function hasDenials(result) {
  return Array.isArray(result.denials) && result.denials.length > 0;
}

/** Cap on one denial field in the stop detail (adapter data is agent-influenced). */
const MAX_DENIAL_FIELD = 200;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

function denialField(value) {
  return typeof value === 'string' ? value.replace(CONTROL_CHARS, ' ').slice(0, MAX_DENIAL_FIELD) : '';
}

/** `tool path; tool path` — each denied tool and path, sanitized and capped. */
function denialDetail(denials) {
  return denials
    .map((d) => [denialField(d?.tool), denialField(d?.path)].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('; ') || 'unknown';
}

/**
 * Build a `wave-attempt` event's data. `attempt` is always recorded;
 * `fingerprint` (the digest the doom-loop compares) only when `print` is set,
 * i.e. the resolved action was retry/revision; `permissions` (the acp adapter's
 * permission decisions) only when `result.permissions` is a non-empty array;
 * `denials` (the command adapter's refused tool/paths) likewise.
 * `agent` (adapter kind and applied model) only when the run carries agent
 * identity, so an untagged run's event is byte-identical to before it existed.
 * Optional keys are spread, never present-and-undefined. Post-wave veto
 * provenance keeps its prior shape.
 */
function attemptData({ wave, attempt, outcome, result, evidence, vetoSource, print, tag }) {
  const printEvidence = print ? { fingerprint: print } : {};
  const hasPermissions = Array.isArray(result.permissions) && result.permissions.length > 0;
  const permissions = hasPermissions ? { permissions: result.permissions } : {};
  const denials = hasDenials(result) ? { denials: result.denials } : {};
  const base = {
    wave: wave.n, attempt, outcome, usage: result.usage, ...evidence, ...printEvidence, ...permissions, ...denials,
    ...tag,
  };
  return vetoSource
    ? { ...base, source: 'hook', point: vetoSource.point, hook: vetoSource.hook }
    : base;
}

/**
 * Converge every orphaned attempt of `wave` (issue #119) BEFORE its attempt
 * loop: each gets a synthetic `wave-attempt {wave, attempt, outcome:
 * 'fail-timeout', reason: 'orphaned'}`, the outcome is routed through the matrix
 * (→ `surface`), the observe-only `on-error` hook fires, and one
 * `wave-failed {wave, action, reason: 'orphaned'}` is appended. Idempotent: the
 * synthetic wave-attempt matches its `wave-started`, so a second resume finds
 * no orphan. Returns the existing matrix-terminal
 * result shape, or null when the wave has no orphan.
 */
function convergeOrphans({ history, wave, matrix, state, feature, now, runHooks }) {
  const orphans = findOrphanAttempts(history).filter((o) => o.wave === wave.n);
  if (orphans.length === 0) return null;
  for (const { attempt } of orphans) {
    state.append({
      feature,
      type: 'wave-attempt',
      actor: 'harness',
      ts: now(),
      data: { wave: wave.n, attempt, outcome: ORPHAN_OUTCOME, reason: ORPHAN_REASON },
    });
  }
  const { action } = resolveOutcome('implement', ORPHAN_OUTCOME, matrix);
  // ── Hook: on-error (observe-only). Fired at this wave-failed terminal
  // (orphan surface), mirroring the matrix abort/surface terminal. ──
  fireHooks(
    runHooks,
    'on-error',
    { feature, wave: wave.n, outcome: ORPHAN_OUTCOME },
    { state, feature, now },
  );
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, action, reason: ORPHAN_REASON },
  });
  return { stopped: 'matrix', ok: false, wave: wave.n, action, outcome: ORPHAN_OUTCOME };
}

/**
 * The wave object handed to `runWave`. A wave that already carries `tasks`
 * (the synthetic end-of-run test wave) is passed unchanged; otherwise the
 * plan's parsed task block for `wave.n` (from `waveTasks`) is attached as
 * `type` + `tasks`, keeping every other field. No entry → `wave` unchanged.
 * Only the agent sees this object — events and gates keep using `wave`.
 */
function waveForAgent(wave, waveTasks) {
  if (wave.tasks) return wave;
  const entry = waveTasks[wave.n];
  if (!entry) return wave;
  return { ...wave, type: entry.type, tasks: entry.tasks };
}

/** Token-budget breaker: stops BEFORE any further model work when spent >= budget. */
function tokenBudgetStop(wave, loop) {
  const { state, feature, now, tokenBudget, stopCtx } = loop;
  if (!(tokenBudget > 0 && loop.spent >= tokenBudget)) return null;
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, reason: 'token-budget', spent: loop.spent, budget: tokenBudget },
  });
  return stopRun({ stopped: 'token-budget', ok: false, wave: wave.n, spent: loop.spent, budget: tokenBudget }, stopCtx);
}

/** Resume verify: on a resumed run, once before the first non-skipped wave. */
function resumeVerifyStop(loop) {
  const { sh, feature, testsByWave, waves, completed, stopCtx } = loop;
  if (completed.size === 0 || loop.resumeVerified) return null;
  loop.resumeVerified = true; // run exactly once, before the first non-skipped wave
  const promised =
    testsByWave == null ? null : promisedUnion(testsByWave, waves, (n) => completed.has(n));
  const verify = presenceGate({ sh, feature, testsByWave, promised });
  return verify.status !== 0 ? stopRun({ stopped: 'resume-verify', ok: false }, stopCtx) : null;
}

/** ── Orphan convergence (#119): an attempt whose process died mid-agent left
 * a `wave-started` with no `wave-attempt`. Surface it to the operator via
 * the matrix before any new attempt runs. Its token spend was never
 * recorded, so the budget breaker under-counts it — that is unrecoverable. ── */
function orphanStop(wave, loop) {
  const { history, matrix, state, feature, now, runHooks, stopCtx } = loop;
  const orphaned = convergeOrphans({ history, wave, matrix, state, feature, now, runHooks });
  return orphaned ? stopRun(orphaned, stopCtx) : null;
}

/** Stages that must pass before any attempt of `wave`, in order: approval
 * re-check, token budget, resume verify, orphan convergence. Returns the stopRun
 * result of a stop, or null. */
async function preWaveStop(wave, loop) {
  const { state, feature, approvalIntact, stopCtx } = loop;
  // Approval re-check fires before EVERY wave — the run's first included —
  // ahead of the budget check and any wave-started: an edited (or
  // un-approved) plan must stop before any agent runs. #151 exempted the
  // first wave on the premise that the entry gate covered it, but the gate
  // fold ignores the plan fingerprint, so only this check catches an edit
  // made after approval (#77).
  const reason = await approvalChangeReason({ state, feature, approvalIntact });
  if (reason) {
    return stopRun({ stopped: 'approval-changed', ok: false, wave: wave.n, reason }, stopCtx);
  }
  // Budget check fires before running THIS wave (and before resume-verify) so
  // an over-budget run stops without doing any further model work.
  return tokenBudgetStop(wave, loop) ?? resumeVerifyStop(loop) ?? orphanStop(wave, loop);
}

/** ── Failed-attempt cap (#77): checked before the pre-wave hooks and any
 * wave-started, so a capped run does no further agent work. ── */
function attemptCapStop(wave, loop) {
  const { maxFailedAttempts, stopCtx } = loop;
  if (!(capEnabled(maxFailedAttempts) && loop.failedAttempts >= maxFailedAttempts)) return null;
  return stopRun(
    { stopped: 'failed-attempt-cap', ok: false, wave: wave.n, failed: loop.failedAttempts, cap: maxFailedAttempts },
    stopCtx,
  );
}

/** ── Hook: pre-wave (veto-capable point). Fired BEFORE runWave. A veto here
 * aborts the wave without running the agent: route the veto outcome through
 * the existing matrix and terminate the same way an agent-emitted outcome
 * would. The veto outcome is validated against the frozen vocabulary first
 * (fail-closed → 'abort-user') so an unknown token never reaches the matrix.
 * First-veto-wins is enforced in the runner. ── */
function preWaveVetoStop(wave, loop) {
  const { state, feature, now, matrix, runHooks, stopCtx } = loop;
  const preVeto = fireHooks(
    runHooks,
    'pre-wave',
    { feature, wave: wave.n, outcome: null },
    { state, feature, now },
  ).veto;
  if (!preVeto) return null;
  const vetoOutcome = safeVetoOutcome(preVeto.outcome);
  const provenance = { point: 'pre-wave', hook: preVeto.hook, outcome: vetoOutcome, source: 'hook' };
  state.append({ feature, type: 'hook-veto', actor: 'harness', ts: now(), data: provenance });
  const { action } = resolveOutcome('implement', vetoOutcome, matrix);
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, action, outcome: vetoOutcome, source: 'hook', point: 'pre-wave', hook: preVeto.hook },
  });
  return stopRun(
    { stopped: 'hook-veto', ok: false, wave: wave.n, action, outcome: vetoOutcome, point: 'pre-wave', hook: preVeto.hook },
    stopCtx,
  );
}

/** Record wave-started, run the agent between the two push-guard tip reads and
 * record an unavailable tip. Returns { result, tipBefore, tipAfter }. */
async function invokeWave(wave, loop, attempt, priorFailure) {
  const { state, feature, now, runWave, sh, waveModels, waveCapabilities, resume, pushGuard, waveTasks } = loop;
  appendWaveStarted({ state, feature, now, wave, attempt, waveModels, waveCapabilities });

  // ADDITIVE second argument: attempt context. A runWave that ignores it is
  // unchanged; one that reads it can make attempt N+1 differ from attempt N.
  const attemptCtx = { attempt, priorFailure };
  if (loop.operatorContextPending) {
    attemptCtx.operatorContext = { context: resume.context, stop: resume.stop };
    loop.operatorContextPending = false;
  }
  const tipBefore = pushGuard ? sh(PUSH_GUARD_SCRIPT, feature) : null;
  const result = await runWave(waveForAgent(wave, waveTasks), attemptCtx);
  const tipAfter = pushGuard ? sh(PUSH_GUARD_SCRIPT, feature) : null;
  if (pushGuard) {
    recordPushCheckUnavailable({ state, feature, now, wave, attempt, before: tipBefore, after: tipAfter });
  }
  return { result, tipBefore, tipAfter };
}

/** A post-wave veto is authoritative: it REPLACES the model's outcome with
 * the (validated, fail-closed) veto outcome and routes THAT through the
 * matrix — exactly generalizing the check-tests-present demotion to any
 * outcome. It supersedes the per-wave test-presence gate (the operator has
 * already decided). */
function postWaveVetoGate(postVeto, { state, feature, now }) {
  const vetoOutcome = safeVetoOutcome(postVeto.outcome);
  state.append({
    feature,
    type: 'hook-veto',
    actor: 'harness',
    ts: now(),
    data: { point: 'post-wave', hook: postVeto.hook, outcome: vetoOutcome, source: 'hook' },
  });
  return {
    outcome: vetoOutcome,
    gated: {
      outcome: vetoOutcome,
      categories: ['hook-veto'],
      summary: `post-wave hook veto (${postVeto.hook})`,
    },
    vetoSource: { point: 'post-wave', hook: postVeto.hook },
  };
}

/** Demotion for a failed presence gate. Fingerprint STABLE, gate-derived
 * fields — NOT the model's variable result text. Two consecutive gate failures
 * must hash equally so the doom-loop breaker trips at the cap instead of
 * burning every attempt when the model merely rewords its output between
 * identical failures. */
function presenceDemotion(gate) {
  const outcome = 'fail-tests';
  return {
    outcome,
    gateOutput: gate.stdout ?? '',
    gated: {
      outcome,
      gateStatus: gate.status,
      categories: ['check-tests'],
      summary: `check-tests gate failed (status ${gate.status})`,
    },
  };
}

/** Per-wave EXECUTING gate: the harness runs the plan's `Verify:` command and
 * reads its REAL exit code — the one thing the presence gate cannot tell us.
 * The command is arbitrary shell from a human-approved plan, so the spine never
 * executes it: check-verify.sh does, through the SAME `sh` port every other
 * guardrail uses, and owns the allow-listed env, the timeout, and the output
 * cap. A failure supplies a different INPUT TOKEN to the matrix; it never adds
 * a branch here and never invents an outcome. `verifyEvidence` is always set so
 * the attempt records what really ran; the demotion keys only on failure. */
function verifyGate(sh, command) {
  const run = sh(VERIFY_SCRIPT, command);
  const verifyEvidence = { verify: { command, status: run.status, passed: run.status === 0 } };
  if (run.status === 0) return { verifyEvidence };
  // A killed-on-timeout command is NOT a retryable test failure: a
  // retry cannot fix a hang, so it takes the existing `fail-timeout`
  // token (matrix action `surface`) instead of `fail-tests`.
  const outcome = run.status === VERIFY_TIMEOUT_STATUS ? 'fail-timeout' : 'fail-tests';
  // check-verify.sh already bounds this excerpt (40 lines / 8000 bytes); the
  // prompt renderer caps it again, unconditionally. Gate-derived fields only,
  // so two identical failures hash equally.
  return {
    verifyEvidence,
    outcome,
    gateOutput: run.stdout ?? '',
    gated: {
      outcome,
      gateStatus: run.status,
      categories: ['check-verify'],
      summary: `check-verify gate failed (status ${run.status})`,
    },
  };
}

/** The Verify gate then the SCOPE gate (#77). Only an outcome still advancing
 * after the presence and Verify gates is scope-checked; a failure demotes it to
 * fail-scope BEFORE the attempt is recorded or the matrix resolves. */
function executingGates(gates, wave, loop) {
  const { sh, feature, matrix, waveVerify } = loop;
  const command = waveVerify[wave.n];
  const verified = command ? { ...gates, ...verifyGate(sh, command) } : gates;
  if (resolveOutcome('implement', verified.outcome, matrix).action !== 'advance') return verified;
  const demoted = scopeDemotion(sh, feature);
  return demoted ? { ...verified, ...demoted } : verified;
}

/**
 * The post-wave gates, in order: the post-wave hook (a veto supersedes
 * everything below), then — only for an outcome the matrix would advance — the
 * per-wave test-PRESENCE gate, the Verify gate and the scope gate. A wave the
 * model thinks succeeded only advances if every test file the plan promised
 * exists on disk at THIS point; a failure DEMOTES it to fail-tests so the
 * existing retry/revision path (bounded budget + doom-loop fingerprint) handles
 * it. The presence guarantee is narrow: it never executes a test, so a
 * present-but-empty or failing test satisfies it. The EXECUTING gate closes that
 * hole (issue #89) for waves declaring a `Verify:` command; the two stay
 * separate checks and neither replaces the other (issue #91).
 *
 * Returns { outcome, gated, gateOutput, verifyEvidence, vetoSource }.
 * `verifyEvidence` is spread (not assigned) onto the attempt event so the key is
 * ABSENT when no command ran. `gateOutput` is the failing gate's captured
 * stdout, fed forward as the retry prompt's excerpt: prompt input ONLY — never
 * recorded on an event and never in the fingerprint.
 */
function applyPostWaveGates(wave, loop, result) {
  const { state, feature, now, matrix, sh, runHooks, testsByWave, waves } = loop;
  const postVeto = fireHooks(
    runHooks,
    'post-wave',
    { feature, wave: wave.n, outcome: result.outcome },
    { state, feature, now },
  ).veto;
  const gates = { outcome: result.outcome, gated: result, verifyEvidence: {}, gateOutput: '', vetoSource: null };
  if (postVeto) return { ...gates, ...postWaveVetoGate(postVeto, loop) };
  if (resolveOutcome('implement', gates.outcome, matrix).action !== 'advance') return gates;
  const presence = wavePresenceGate({ sh, feature, testsByWave, waves, wave });
  if (presence.status !== 0) return { ...gates, ...presenceDemotion(presence) };
  return executingGates(gates, wave, loop);
}

/**
 * Apply the push guard, resolve the matrix action, append the `wave-attempt`
 * event and accumulate the run-wide counters. The push guard is applied
 * REGARDLESS of the reported outcome (a push to the default branch is a protocol
 * violation even on a failing attempt) and LAST, so it overrides every demotion
 * and veto; the outcome is then no longer the veto's, so the veto provenance tag
 * is dropped. Returns { outcome, action, print, gateOutput, vetoSource }.
 */
function recordAttempt(wave, loop, attempt, { result, tipBefore, tipAfter }, gates) {
  const { state, feature, now, matrix, pushGuard, agent, waveModels } = loop;
  let { outcome, gated, gateOutput, vetoSource } = gates;
  const pushDemoted = pushGuard ? pushGuardDemotion(tipBefore, tipAfter) : null;
  if (pushDemoted) {
    ({ outcome, gateOutput, gated } = pushDemoted);
    vetoSource = null;
  }
  // `tasks` rides on the same REAL runWave result as `usage` and is likewise
  // OPTIONAL. Spread, not assigned, so the key is ABSENT rather than
  // present-and-undefined when the result carries none. DATA-ONLY — no fold in
  // events.js reads it.
  const taskEvidence = result.tasks ? { tasks: result.tasks } : {};
  // The MATRIX decides what happens next — never inline retry arithmetic.
  // Resolved BEFORE the attempt is recorded so a failing (retry/revision)
  // attempt carries the SAME fingerprint the doom-loop breaker compares —
  // which lets a resumed run seed `lastPrint` from the log (issue #119).
  const { action } = resolveOutcome('implement', outcome, matrix);
  const print = FINGERPRINTED_ACTIONS.has(action) ? fingerprint(gated) : null;
  // Usage is recorded even when a gate demoted `outcome` (the demoted `gated`
  // object carries no usage); it is OPTIONAL, so a missing one is undefined.
  state.append({
    feature,
    type: 'wave-attempt',
    actor: 'harness',
    ts: now(),
    data: attemptData({
      wave, attempt, outcome, result, evidence: { ...taskEvidence, ...gates.verifyEvidence }, vetoSource, print,
      tag: agentTag(agent, waveModels, wave),
    }),
  });
  // Accumulate this attempt's token spend for the budget breaker. A missing
  // total contributes 0, never NaN.
  loop.spent += result.usage?.total ?? 0;
  if (outcome !== SUCCESS_OUTCOME) loop.failedAttempts += 1;
  return { outcome, action, print, gateOutput, vetoSource };
}

/** ── Hook: wave-complete (observe-only), fired in the advance block as the wave
 * is recorded complete; then the `wave-complete` event. Returns null (advanced). */
function advanceWave(wave, loop, outcome) {
  const { state, feature, now, runHooks } = loop;
  fireHooks(
    runHooks,
    'wave-complete',
    { feature, wave: wave.n, outcome },
    { state, feature, now },
  );
  state.append({
    feature,
    type: 'wave-complete',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n },
  });
  return null;
}

/** ── Hook: on-error (observe-only), fired at the doom-loop wave-failed terminal;
 * then the `wave-failed` event (tagged with the veto provenance, if any). */
function doomLoopStop(wave, loop, { outcome, vetoSource }) {
  const { state, feature, now, runHooks, stopCtx } = loop;
  fireHooks(
    runHooks,
    'on-error',
    { feature, wave: wave.n, outcome },
    { state, feature, now },
  );
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: vetoSource
      ? { wave: wave.n, reason: 'doom-loop', source: 'hook', point: vetoSource.point, hook: vetoSource.hook }
      : { wave: wave.n, reason: 'doom-loop' },
  });
  return stopRun({ stopped: 'doom-loop', ok: false, wave: wave.n, outcome }, stopCtx);
}

/** 'abort' | 'surface' (and any other declared terminal action). ── Hook: on-error
 * (observe-only), fired at this wave-failed terminal (matrix abort/surface). */
function terminalStop(wave, loop, { outcome, action, vetoSource }) {
  const { state, feature, now, runHooks, stopCtx } = loop;
  fireHooks(
    runHooks,
    'on-error',
    { feature, wave: wave.n, outcome },
    { state, feature, now },
  );
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: vetoSource
      ? { wave: wave.n, action, outcome, source: 'hook', point: vetoSource.point, hook: vetoSource.hook }
      : { wave: wave.n, action },
  });
  return stopRun({ stopped: 'matrix', ok: false, wave: wave.n, action, outcome }, stopCtx);
}

/**
 * Dispatch a non-advancing attempt. A terminal action stops the run. A
 * retry/revision fires the observe-only on-retry hook, then the doom-loop
 * breaker: an identical *failure* fingerprint twice in a row means the retry is
 * provably stuck — abort rather than burn the budget. Only failing outcomes are
 * fingerprinted, so a genuine success can never trip it. Otherwise the attempt's
 * failure is captured for the NEXT attempt (back-pressure, issue #90) —
 * deliberately AFTER the doom-loop verdict: the capture is prompt input only and
 * never participates in that verdict or in MAX_ATTEMPTS. `run` carries the
 * per-wave `lastPrint`/`priorFailure`. Returns a stop result, or null to retry
 * within the bounded budget (the cap is the hard ceiling).
 */
function retryOrStop(wave, loop, attempt, rec, run, result) {
  const { state, feature, now, runHooks } = loop;
  const { outcome, action, print, gateOutput } = rec;
  if (action !== 'retry' && action !== 'revision') return terminalStop(wave, loop, rec);
  fireHooks(
    runHooks,
    'on-retry',
    { feature, wave: wave.n, outcome },
    { state, feature, now },
  );
  if (print === run.lastPrint) return doomLoopStop(wave, loop, rec);
  run.lastPrint = print;
  run.priorFailure = capturePriorFailure({
    attempt, outcome, output: gateOutput, result, wave, state, feature, now,
  });
  return null;
}

/** Stop at once on permission denials; the attempt is already on the log. */
function permissionDeniedStop(wave, loop, denials) {
  const detail = denialDetail(denials);
  return stopRun(
    { stopped: 'permission-denied', ok: false, wave: wave.n, detail, reason: 'permission-denied' },
    loop.stopCtx,
  );
}

/** Budget exhausted without an advance (and without a doom-loop trip).
 * ── Hook: on-error (observe-only), fired at this wave-failed terminal. */
function exhaustedStop(wave, loop) {
  const { state, feature, now, runHooks, stopCtx } = loop;
  fireHooks(
    runHooks,
    'on-error',
    { feature, wave: wave.n, outcome: null },
    { state, feature, now },
  );
  state.append({
    feature,
    type: 'wave-failed',
    actor: 'harness',
    ts: now(),
    data: { wave: wave.n, reason: 'budget-exhausted' },
  });
  return stopRun({ stopped: 'budget', ok: false, wave: wave.n }, stopCtx);
}

/**
 * Run ONE wave (a plan wave, or the synthetic end-of-run test wave) through the
 * per-wave body: approval re-check, token budget, resume verify, orphan
 * convergence, the bounded attempt loop (hooks, runWave, presence/Verify/scope
 * gates, push guard, matrix, doom loop) and wave-complete. Extracted verbatim
 * from the deliverSpine loop; the run-wide mutable counters live on `loop`
 * (`spent`, `failedAttempts`, `resumeVerified`, `operatorContextPending`).
 * Returns the stopRun result of a terminal stop, or null when the wave advanced.
 */
async function runOneWave(wave, loop) {
  const { state, feature, now, runHooks, maxAttempts, history } = loop;
  const preStop = await preWaveStop(wave, loop);
  if (preStop) return preStop;

  // ── Resume seeding (#119): continue the attempt budget and the doom-loop
  // fingerprint from attempts recorded since the wave's last terminal
  // wave-failed. After a terminal stop the wave re-runs with a full budget; a
  // legacy log (no fingerprint) seeds null and cannot trip the breaker. ──
  const prior = priorAttemptState(history, wave.n);
  // `priorFailure` (back-pressure, issue #90): the previous attempt's captured
  // failure, fed to the NEXT attempt so a retry differs by more than model
  // nondeterminism. Scoped per wave and null on the first attempt.
  const run = { lastPrint: prior.lastPrint, priorFailure: null };

  for (let attempt = prior.attempts + 1; attempt <= maxAttempts; attempt += 1) {
    const attemptStop = attemptCapStop(wave, loop) ?? preWaveVetoStop(wave, loop);
    if (attemptStop) return attemptStop;
    const ran = await invokeWave(wave, loop, attempt, run.priorFailure);
    const gates = applyPostWaveGates(wave, loop, ran.result);
    const rec = recordAttempt(wave, loop, attempt, ran, gates);
    // ── Hook: on-outcome (observe-only). Fired after the matrix resolves the
    // outcome, before the action is dispatched. Observe + emit only. ──
    fireHooks(
      runHooks,
      'on-outcome',
      { feature, wave: wave.n, outcome: rec.outcome },
      { state, feature, now },
    );
    if (rec.action === 'advance') return advanceWave(wave, loop, rec.outcome);
    // A non-advancing attempt that the agent CLI says was refused permission:
    // retrying cannot succeed, so stop before the retry/doom-loop paths.
    if (hasDenials(ran.result)) return permissionDeniedStop(wave, loop, ran.result.denials);
    const stopped = retryOrStop(wave, loop, attempt, rec, run, ran.result);
    if (stopped) return stopped;
  }
  return exhaustedStop(wave, loop);
}

/** The four run-wide counters, seeded from the event log and the resume flag. */
function seedCounters(history, resume) {
  // ── Resume verify (cheap, once): if a prior run already advanced one or more
  // waves, the per-wave gate that guarded THIS run never ran for them. Before
  // touching the first non-skipped wave, run ONE cumulative test-PRESENCE check
  // to confirm every test file the plan promised so far exists on disk. If one
  // is absent, escalate — don't build on a base with unwritten tests. Nothing
  // here executes a test, so this says nothing about whether the prior work
  // behaves correctly; execution-based verification does not exist yet (see
  // issue #89). A fresh run (nothing skipped) does not run this. ──
  const resumeVerified = false;

  // ── Token-budget circuit breaker. OPTIONAL: a non-positive `tokenBudget`
  // (unset/0/negative) fully disables it. Otherwise we accumulate each wave's
  // recorded usage (`result.usage.total`, missing → 0) and, BEFORE starting the
  // next wave, graceful-abort if cumulative spend has reached/exceeded the
  // budget — a terminal return in the style of the other `stopped:` paths.
  //
  // Seeded from prior runs' recorded usage so a RESUMED deliver INHERITS earlier
  // spend: the budget is a lifetime ceiling for the feature, not a fresh
  // per-invocation allowance (a crash-looping deliver can't blow past it by
  // resuming). On a fresh run the log carries no wave-attempt usage, so this is 0. ──
  const spent = totalUsage(history).total;

  // Cumulative failed-attempt count for the cap, seeded from the log so it
  // spans resumed runs until a deliver-stopped resets it.
  const failedAttempts = failedAttemptsSinceStop(history);

  // Operator resume context rides on the FIRST runWave call of this run only —
  // not attempt===1: skipped waves and resumed attempt counts make that wrong.
  const operatorContextPending = Boolean(resume);
  return { resumeVerified, spent, failedAttempts, operatorContextPending };
}

/**
 * Seed the run-wide state onto `loop` from the plan and the event log, and
 * return the wave list with the set of waves a prior run already advanced.
 */
function seedRun(loop) {
  const { state, feature, resume } = loop;
  const plan = state.plan(feature);
  const waves = (plan && plan.waves) || [];

  // ── Resume: waves that already advanced on a prior run carry a `wave-complete`
  // event. Skip them — never re-run runWave or append duplicate attempt/complete
  // events. Keyed strictly off `wave-complete`, so a wave that crashed mid-run
  // (attempt logged, never advanced) is NOT skipped and resumes here. ──
  const history = state.history(feature);
  const completed = resumeFrom(history);

  // The per-wave body (runOneWave) reads the run's ports from `loop` and
  // MUTATES its four run-wide counters in place, so they carry across waves.
  Object.assign(loop, { waves, completed, history }, seedCounters(history, resume));
  return { waves, completed };
}

/**
 * Record the run start, validate the hooks dir and run the prepare port, then
 * seed `loop`. Returns `{ stop }` (a stopRun result) or `{ waves, completed }`.
 */
async function startRun(loop) {
  const { state, feature, now, resume, hookPreflight, prepare } = loop;
  state.append({ feature, type: 'deliver-started', actor: 'harness', ts: now() });
  if (resume) appendRunResumed({ state, feature, now, resume });
  // Every return after this line is a stop (except success) and MUST go
  // through stopRun so the run's last event is exactly one `deliver-stopped`.
  loop.stopCtx = { state, feature, now };

  // ── Hook pre-flight (Task 2.2). Validate the hooks dir ONCE up front so an
  // unreadable/malformed dir surfaces deterministically here rather than mid-wave.
  // Reuses the runner's discovery (injected) — no duplicated FS logic. An ABSENT
  // dir is a silent no-op (default NOOP_PREFLIGHT): nothing to validate, nothing
  // changes. A malformed dir is allowed to throw to the caller. ──
  hookPreflight();

  // ── Prepare (sync/merge/in-progress). OPTIONAL injected port: absent changes
  // nothing. Runs before orphan convergence and every wave, so a conflict stops
  // the run before any agent touches the branch. ──
  if (prepare) {
    const prepStop = await runPrepare({ prepare, state, feature, now });
    if (prepStop) return { stop: stopRun(prepStop, loop.stopCtx) };
  }
  return seedRun(loop);
}

/**
 * An approval recorded during the LAST wave has no next pre-wave re-check to
 * catch it: refuse to post-check or open the PR on it (#158). History-only —
 * the approvalIntact port is deliberately NOT called here (one call per wave).
 */
function approvalDuringRunStop(loop) {
  const { state, feature, waves, stopCtx } = loop;
  if (approvedDuringRun(state.history(feature)).length === 0) return null;
  const lastWave = waves.length > 0 ? waves[waves.length - 1].n : undefined;
  return stopRun(
    { stopped: 'approval-changed', ok: false, wave: lastWave, reason: APPROVED_DURING_RUN_REASON },
    stopCtx,
  );
}

/** The stopRun result for a land.sh outcome that is neither landed nor ineligible. */
function landFailureStop(land, stopCtx, landBase) {
  const detail =
    land.status === LAND_EXIT_LANDED
      ? `land.sh exited 0 without a parseable "landed base=<sha> head=<sha>" final line; ` +
        `the push may already have happened — inspect ${landBase} before re-running`
      : `land.sh exited ${land.status}${land.stderr ? `: ${String(land.stderr).trim()}` : ''}`;
  return stopRun({ stopped: FINISH_FAILED, ok: false, detail, reason: detail }, stopCtx);
}

/**
 * Run land.sh after beforePr. Returns `{ landed }` on a parsed success,
 * `{}` for exit 3 (fall back to the PR path), else `{ stop }`.
 */
function runLand(loop) {
  const { sh, feature, stopCtx, landBase } = loop;
  const landRun = sh(LAND_SCRIPT, feature);
  if (landRun.status === LAND_EXIT_NOT_ELIGIBLE) return {};
  const landed = landRun.status === LAND_EXIT_LANDED ? parseLandedLine(landRun.stdout) : null;
  if (landed) return { landed };
  return { stop: landFailureStop(landRun, stopCtx, landBase) };
}

/**
 * DET post-checks: existing bash guardrails, called by path via the injected
 * `sh`. A non-zero exit halts the spine before the PR is recorded. Returns
 * `{ stop }` for a failed check (or beforePr finish step), `{ landed }` when
 * land is on and land.sh landed the work (open-pr.sh is then NOT run), else `{}`.
 */
async function runPostChecks(loop, finish) {
  const { sh, feature, stopCtx, land } = loop;
  for (const script of POST_CHECKS) {
    if (finish && script === FINISH_BEFORE_SCRIPT) {
      const failure = await runFinishStep(finish.beforePr);
      if (failure) {
        const { detail } = failure;
        return { stop: stopRun({ stopped: FINISH_FAILED, ok: false, detail, reason: detail }, stopCtx) };
      }
    }
    if (land && script === FINISH_BEFORE_SCRIPT) {
      const outcome = runLand(loop);
      if (outcome.stop || outcome.landed) return outcome;
    }
    const check = sh(`scripts/${script}`, feature);
    if (check.status !== 0) {
      return { stop: stopRun({ stopped: 'post-check', ok: false, check: script, status: check.status }, stopCtx) };
    }
  }
  return {};
}

/**
 * Everything after the wave loop: the end-of-run test wave and final guard
 * (only when `testWave` is supplied; also runs on resume, so a run whose plan
 * waves all completed earlier still cannot reach the PR with listed tests
 * missing), the approval-during-run check, the post-checks, the delivery marker
 * (`landed` when land.sh landed the work, else `pr-opened`), and the matching
 * afterLand / afterPr finish step.
 */
async function finishRun(loop) {
  const { state, feature, now, waves, testWave, finish } = loop;
  if (testWave) {
    const stop = await runTestWaveAndGuard(testWave, loop);
    if (stop) return stop;
  }
  const approvalStop = approvalDuringRunStop(loop);
  if (approvalStop) return approvalStop;
  const { stop: checkStop, landed } = await runPostChecks(loop, finish);
  if (checkStop) return checkStop;

  state.append(
    landed
      ? { feature, type: 'landed', actor: 'harness', ts: now(), data: { base: landed.base, head: landed.head } }
      : { feature, type: 'pr-opened', actor: 'harness', ts: now() },
  );

  // The marker moves the run to the terminal `delivered` phase: an afterLand /
  // afterPr failure is reported in the result only — appending here would throw.
  if (finish) {
    const failure = await runFinishStep(landed ? finish.afterLand : finish.afterPr);
    if (failure) {
      const { detail } = failure;
      return { ok: false, stopped: FINISH_FAILED, detail, reason: detail, afterPr: true };
    }
  }

  return landed ? { ok: true, waves: waves.length, landed } : { ok: true, waves: waves.length };
}

/**
 * Run the deliver spine for one feature.
 *
 * @param {Object} args
 * @param {string} args.feature
 * @param {import('./events.js').StateStore} args.state
 * @param {Object} args.docs - ArtifactStore (read/write); unused branches reserved
 * @param {Object} args.matrix - a pre-loaded stop-condition matrix
 * @param {Object} args.gates - the loaded gate policy (passed through for parity)
 * @param {(wave: Object, attemptCtx: { attempt: number, priorFailure: (Object|null), operatorContext?: Object }) => Promise<{ outcome: string }>} args.runWave
 *   MODEL boundary. The second argument is ADDITIVE attempt context: the 1-based
 *   `attempt` number and the previous attempt's captured `priorFailure` (null on
 *   the first attempt, and whenever capture degraded), plus `operatorContext` on
 *   the run's first call only when `resume` is set. A runWave/adapter that
 *   IGNORES it behaves exactly as it did before it existed — the spine's control
 *   flow does not depend on the callee reading it.
 * @param {(script: string, arg: (string|string[])) => { status: number }} args.sh - Bash boundary.
 *   `arg` is the feature (or a Verify command) — except the scoped presence gate,
 *   which passes the promised test paths as an array (cli.js turns it into `--only`).
 * @param {() => string} args.now - injected clock (ISO timestamp)
 * @param {number} [args.maxAttempts] - per-wave attempt ceiling (defaults to MAX_ATTEMPTS); injectable for tests
 * @param {number} [args.tokenBudget] - optional cumulative token ceiling; 0/null/undefined disables the breaker (no behavior change)
 * @param {Record<number, string>} [args.waveVerify] - optional per-wave verification
 *   commands, keyed by wave number (parsed from the plan's `Verify:` lines by
 *   cli.js and passed through, exactly as tokenBudget is). A wave ABSENT from the
 *   map runs no command and records no `verify` key — so a plan declaring no
 *   `Verify:` anywhere produces the event sequence it did before this existed.
 *   The spine never executes the command itself: it hands it to
 *   scripts/check-verify.sh through the injected `sh` port, which owns the
 *   allow-listed env, the timeout, and the output cap.
 * @param {Record<number, string>} [args.waveModels] - optional per-wave model ids,
 *   keyed by wave number (parsed from the plan's `Model:` lines by cli.js
 *   parseWaveModels and passed through, exactly as waveVerify is). Recorded as
 *   `model` on each `wave-started`. A wave ABSENT from the map (or mapped to an
 *   empty/non-string value) records no `model` key — so a plan declaring no
 *   `Model:` anywhere produces the event sequence it did before this existed.
 * @param {Record<number, string[]>} [args.waveCapabilities] - optional per-wave
 *   EFFECTIVE capability classes, keyed by wave number, for capability-constrained
 *   waves only (resolved by cli.js from the plan's `Capabilities:` lines and the
 *   project deny list). Recorded as `capabilities` on each `wave-started`. A wave
 *   ABSENT from the map records no `capabilities` key, so a plan with no
 *   declaration and no deny list produces the event sequence it did before this
 *   existed. Recording only: enforcement is the agent adapter's job.
 * @param {(point: string, ctx: Object) => { ran: Array, veto: (Object|null), failures: Array }} [args.runHooks]
 *   wave-lifecycle hook runner (from createHookRunner). OBSERVE-ONLY in this wave:
 *   fired at six lifecycle points, its observations/failures are recorded as
 *   hook-observed / hook-failed events. Defaults to a neutral no-op so that with
 *   NO hooks dir the appended event sequence is byte-for-byte identical to before
 *   (AC#1). The veto reroute is Wave 3 — not implemented here.
 * @param {() => void} [args.hookPreflight] - deliver-start hook directory probe.
 *   Run ONCE right after `deliver-started`, it discovers/validates the hooks dir
 *   up front so an unreadable or malformed dir surfaces deterministically/early
 *   rather than mid-wave. An ABSENT dir is a silent no-op (the common case —
 *   changes nothing). Reuses the runner's own discovery (no duplicated FS logic);
 *   defaults to a no-op so omitting it is exactly today's behavior (AC#1). It may
 *   throw on a malformed dir; the spine lets that surface to the caller.
 * @param {{ context: string, recordedBy: string, stop: { class: string, reason: string, decision: string, wave?: number, action?: string, outcome?: string } }|null} [args.resume]
 *   OPTIONAL operator resume context (the latest stop's data plus the operator's
 *   free-text context). When set, an audit-only `run-resumed` event is appended
 *   directly after `deliver-started` (never when the entry gate refuses), and the
 *   FIRST runWave call of this run — whichever wave/attempt that is — receives
 *   `operatorContext: { context, stop }` on its attemptCtx; every later call omits
 *   the key. Null/absent adds no event and no attemptCtx key (byte-for-byte today).
 * @param {boolean} [args.pushGuard] - OPTIONAL push guard (default false). When
 *   true, the default branch tip is read through `sh(PUSH_GUARD_SCRIPT, feature)`
 *   immediately before and after every runWave. A moved tip demotes that attempt
 *   to `fail-protocol` (matrix `abort`) regardless of the agent's outcome, and
 *   overrides any presence/Verify/scope demotion or post-wave veto. A failed read
 *   appends an audit-only `push-check-unavailable` and does not demote. False
 *   never calls the script — the event sequence is byte-for-byte today's.
 * @param {() => Promise<{ ok: true, data: { base: string, merged: boolean, fastForwarded: boolean, committed: boolean, pushed: boolean } } | { ok: false, stopped: ('merge-conflict'|'prepare-failed'), detail: string, base?: string, branch?: string }>} [args.prepare]
 *   OPTIONAL prepare port (sync, merge origin/<base>, in-progress commit). Run
 *   ONCE after `deliver-started`, any `run-resumed`, and the hook pre-flight, and
 *   BEFORE orphan convergence and the first wave. `ok` appends an audit-only
 *   `run-prepared` carrying `data`; otherwise the run stops through stopRun
 *   (`merge-conflict` = needs-decision, `prepare-failed` = failed). A port that
 *   THROWS is treated as `prepare-failed` with the error message as detail.
 *   Absent (default) runs nothing — the event sequence is byte-for-byte today's.
 * @param {{ beforePr: () => Promise<{ ok: true, data?: Object } | { ok: false, detail: string }>, afterPr: () => Promise<{ ok: true, data?: Object } | { ok: false, detail: string }> }} [args.finish]
 *   OPTIONAL finish port. `beforePr` runs immediately before the `open-pr.sh`
 *   post-check; a failure (or throw) stops the run through stopRun as
 *   `finish-failed` (failed) — open-pr.sh is NOT run and `pr-opened` is NOT
 *   appended. `afterPr` runs after the `pr-opened` append; because `delivered`
 *   is terminal NOTHING may be appended after it, so a failure (or throw)
 *   returns `{ ok: false, stopped: 'finish-failed', detail, reason, afterPr: true }`
 *   with no event. A step that THROWS uses the error message as detail.
 *   Absent (default) runs nothing — the event sequence is byte-for-byte today's.
 * @param {boolean} [args.land] - OPTIONAL landing path (default false). When true,
 *   after `beforePr` the spine runs `scripts/land.sh` through `sh` in place of
 *   `open-pr.sh`: exit 0 with a parseable final `landed base=<sha> head=<sha>`
 *   line appends `landed` (data `{ base, head }`) and runs `finish.afterLand`
 *   (a failure is reported with `afterPr: true`, nothing appended after the
 *   marker); exit 3 (not eligible) falls through to `open-pr.sh` and `pr-opened`
 *   exactly as today; any other status, or exit 0 without a parseable line,
 *   stops `finish-failed`. False never calls land.sh — byte-for-byte today's.
 * @param {string} [args.landBase] - base branch NAME used in the unparseable-
 *   success detail so the operator knows which branch to inspect.
 * @param {Record<number, string[]>|null} [args.testsByWave] - OPTIONAL per-wave
 *   promised test files, keyed by wave number (computed by cli.js from the plan's
 *   Tests-to-Write and passed through, as waveVerify is). When set, the per-wave
 *   presence gate after wave k checks only the de-duplicated union promised by
 *   plan waves n <= k, and resume-verify checks only the COMPLETED waves' union;
 *   an empty union skips the script and proceeds as a pass. A non-zero gate still
 *   demotes to `fail-tests` (fail closed). Null/absent (default) calls
 *   `sh(check-tests-present, feature)` exactly as before.
 * @param {{ paths: string[], missing: (paths: string[]) => string[] }|null} [args.testWave]
 *   OPTIONAL end-of-run test wave (computed by cli.js from the plan's Tests to
 *   Write). After the last plan wave, `missing(paths)` is called; a non-empty
 *   result runs ONE synthetic wave `{ n: N+1, type: 'sequential', kind: 'tests',
 *   tasks }` (one "Write <path>" task per missing path) through the same per-wave
 *   body as a plan wave, unless a prior run already completed wave N+1. Its
 *   `wave-started` carries `kind: 'tests'`; its presence gate checks the plan's
 *   full promised union plus the synthetic paths. Then a final guard re-calls
 *   `missing(paths)`: anything still missing stops the run as `tests-missing`
 *   (fail closed, also when the port throws or returns a non-array). The result's
 *   `waves` stays the plan's wave count. Null/absent (default) changes nothing.
 * @param {Record<number, { type: string, tasks: Array<{ title: string, files: string, what: string, validate: string }> }>} [args.waveTasks]
 *   OPTIONAL per-wave task blocks, keyed by wave number (parsed by cli.js from
 *   the plan via taskBlocksByWave and passed through, as waveVerify is). On the
 *   runWave call only, a plan wave with an entry is passed as
 *   `{ ...wave, type, tasks }` so the agent's prompt lists its tasks; a wave that
 *   already has `tasks` (the synthetic test wave) or has no entry is passed
 *   unchanged. Events and every other call are unaffected. Absent (default `{}`)
 *   passes each wave exactly as before.
 * @param {{ adapter: string, modelApplies: boolean, model?: string }|null} [args.agent]
 *   OPTIONAL agent identity (cli.js agentIdentity plus the run-default model).
 *   When set, each `wave-attempt` records `agent: { adapter, model? }` — `model`
 *   is the applied one (per-wave override, else the default) and is omitted when
 *   the adapter applies none. DATA-ONLY: no gate or existing fold reads it.
 *   Null/absent (default) records no `agent` key — byte-for-byte today's events.
 * @returns {Promise<Object>} structured terminal result
 */
export async function deliverSpine({
  feature,
  state,
  docs, // eslint-disable-line no-unused-vars -- reserved ArtifactStore port
  matrix,
  gates, // eslint-disable-line no-unused-vars -- loaded policy, parity with ports
  runWave,
  sh,
  now,
  maxAttempts = MAX_ATTEMPTS,
  tokenBudget = null,
  waveVerify = {},
  waveModels = {},
  waveCapabilities = {},
  runHooks = NOOP_HOOKS,
  hookPreflight = NOOP_PREFLIGHT,
  approvalIntact = ALWAYS_INTACT,
  maxFailedAttempts = null,
  resume = null,
  pushGuard = false,
  prepare = null,
  finish = null,
  testsByWave = null,
  testWave = null,
  waveTasks = {},
  agent = null, land = false, landBase = DEFAULT_LAND_BASE,
}) {
  const g = await state.gate(feature, 'approved');
  if (!g.passed) {
    return { stopped: 'gate', gate: 'approved', reason: g.reason };
  }
  const loop = { state, feature, now, matrix, runWave, sh, maxAttempts, tokenBudget, waveVerify, waveModels, waveCapabilities,
    runHooks, approvalIntact, maxFailedAttempts, resume, pushGuard, testsByWave, waveTasks, hookPreflight, prepare, finish, testWave, agent, land, landBase };
  const { stop, waves, completed } = await startRun(loop);
  if (stop) return stop;
  const halt = await runPendingWaves(waves, completed, loop);
  if (halt) return halt;
  return finishRun(loop);
}

// Runs each plan wave a prior run has not completed, in order; returns the first
// halting result, or null when every wave proceeded.
async function runPendingWaves(waves, completed, loop) {
  for (const wave of waves) {
    const halt = completed.has(wave.n) ? null : await runOneWave(wave, loop);
    if (halt) return halt;
  }
  return null;
}
