/**
 * Event model and the pure state fold for the RAD harness.
 *
 * State is a *projection* of an append-only event log (design Decision 2):
 * `reduce(history)` is a pure function of an in-memory event array — no
 * filesystem, no git, no I/O. Everything else (phase, gates, status headers)
 * is a view of the log.
 *
 * See docs/harness-state-store.md for the authoritative spec.
 */

/**
 * A single lifecycle event for one feature. The store never calls Date.now();
 * `ts` is always supplied by the caller.
 *
 * @typedef {Object} Event
 * @property {string}  feature      - feature slug the event belongs to
 * @property {string}  type         - event type, e.g. 'deliver-started' |
 *   'wave-attempt' | 'wave-complete' | 'wave-failed' | 'approved' |
 *   'pr-opened' | 'revision-requested' | 'research-created' | 'plan-created' |
 *   'hook-observed' | 'hook-veto' | 'hook-failed' | 'done' |
 *   'owner-claimed' | 'owner-released' | 'architecture-approved' |
 *   'capture-failed' | 'wave-started' | 'deliver-stopped' | 'run-resumed' |
 *   'push-check-unavailable' | 'run-prepared' | 'landed'.
 *   `landed` is a delivery marker with phase `delivered`, exactly like
 *   `pr-opened`: a feature delivered outside the deliver PR path (see
 *   DELIVERY_MARKER_TYPES / isDeliveryMarker). It is a plain append.
 *   `run-prepared` is the eighth AUDIT-ONLY event: when the deliver spine is
 *   given a `prepare` port and it succeeds, the spine appends it after
 *   `deliver-started` (and any `run-resumed`) and before the first wave. Its
 *   `data` is `{ base, merged, fastForwarded, committed, pushed }` — the default
 *   branch merged from and what the prepare step did. It carries NO authority
 *   (never a gate, never an outcome) and establishes NO phase (absent from
 *   PHASE_BY_TYPE), so a history with it folds identically to one without it.
 *   `push-check-unavailable` is the seventh AUDIT-ONLY event: when the deliver
 *   spine's push guard is on and either default-branch tip read around a wave
 *   (scripts/default-tip.sh) fails, it appends `{ wave, attempt, status }` —
 *   `status` is the read's non-zero exit — and does NOT demote the attempt. It
 *   carries NO authority (never a gate, never an outcome) and establishes NO
 *   phase (absent from PHASE_BY_TYPE), so a history with it folds identically to
 *   one without it.
 *   `run-resumed` is the sixth AUDIT-ONLY event: the deliver spine appends it
 *   immediately after `deliver-started` when `rad deliver --resume --context` is
 *   used. Its `data` is `{ context, recordedBy, stop: { class, reason[, wave] } }`
 *   — the operator's context and the stop it answers. It carries NO authority
 *   (never a gate, never an outcome) and establishes NO phase (absent from
 *   PHASE_BY_TYPE), so a history with it folds identically to one without it.
 *   `deliver-stopped` is the fifth AUDIT-ONLY event (#77): the deliver spine
 *   appends exactly one as the LAST event of every run that stopped after
 *   `deliver-started` (never on success, never on a pre-start gate stop). Its
 *   `data` is `{ class: 'needs-decision' | 'failed', reason, decision[, wave,
 *   action, outcome, detail] }` (see harness/stops.js). `detail?` is the spine's
 *   free-text stop reason (e.g. why approval changed, #161), present only when
 *   the terminal carried a non-empty one. It establishes NO phase (absent
 *   from PHASE_BY_TYPE), so a later re-run may append after it.
 *   `wave-started` is the fourth AUDIT-ONLY event (#119): the deliver spine
 *   appends `{ wave, attempt[, model] }` BEFORE running a wave's agent, so a
 *   crash mid-run leaves a durable trace. It establishes NO phase (absent from
 *   PHASE_BY_TYPE) and carries no outcome. A `wave-started` with no LATER
 *   `wave-attempt` of the same wave + attempt is an ORPHAN (see
 *   findOrphanAttempts); on resume it is converged into a synthetic
 *   `wave-attempt { wave, attempt, outcome: 'fail-timeout', reason: 'orphaned' }`.
 *   `wave-attempt` `data` MAY also carry `attempt` (1-based positive integer —
 *   absent on legacy events, whose ordinal is inferred by per-wave order),
 *   `fingerprint` (non-empty string, recorded on retry/revision attempts for
 *   the doom-loop check), and `reason: 'orphaned'` (only on the synthetic
 *   converged attempt). All are additive and absent-by-default.
 *   `owner-claimed` / `owner-released` are DATA-ONLY ownership events: they
 *   establish NO phase (absent from PHASE_BY_TYPE) and carry no outcome (never
 *   routed through resolveOutcome). Their provenance (who claimed/released) is
 *   carried in `event.data` by later waves; the model only recognizes the types.
 *   `architecture-approved` is an AUDIT-ONLY event with the same shape: it
 *   establishes NO phase (absent from PHASE_BY_TYPE) and carries no outcome — it
 *   records that an architecture review signed off, with no effect on the fold.
 *   It is NOT the deliver gate (that remains the `approved` event); it is a
 *   separate audit signal and has no rule in gates.yaml.
 *   `capture-failed` is the third AUDIT-ONLY event of that family: the deliver
 *   spine appends it when FAIL-OPEN prompt enrichment degraded — capturing the
 *   previous attempt's failure into the next attempt's `priorFailure` threw, so
 *   the retry proceeded with the enrichment-absent prompt. It establishes NO
 *   phase (absent from PHASE_BY_TYPE), carries no outcome, and leaves the fold
 *   unaffected; its `data` records `{ wave, attempt, outcome, what, reason }` so
 *   the degradation is legible rather than swallowed. Because the capture is
 *   prompt input only, it decides nothing and gates nothing.
 *
 *   The `approved` event's `data` MAY carry an optional `fingerprint` field (a
 *   string hash of the plan body, from harness/plan-fingerprint.js) attesting to
 *   WHICH plan body was approved. The fold does not read it; it is data-only.
 *
 *   The `wave-attempt` event's `data` MAY carry OPTIONAL, data-only keys that
 *   record what the wave agent claimed it did, and (`permissions`) what RAD
 *   answered its permission requests (see WaveAttemptEvidence below).
 *   All are ADDITIVE and ABSENT-BY-DEFAULT: when the wave result carries none,
 *   the appended event is byte-identical to a pre-existing one, and every fold in
 *   this module returns identical results on a history that lacks them. No fold
 *   reads any of them.
 * @property {string}  actor        - WHO the event is attributed to (human identity)
 * @property {string}  ts           - ISO timestamp, passed in by the caller
 * @property {string} [recordedBy]  - WHO physically ran the command, if not `actor`
 * @property {string} [role]        - verified role token (present on `approved` events;
 *   frozen at write-time by recordApproval after check-role.sh confirms the actor
 *   holds the required role). `actor` is the human identity; `role` is the authority.
 * @property {Object} [data]        - event-specific payload
 */

/**
 * Provenance payload carried by the three hook lifecycle events
 * (`hook-observed` | `hook-veto` | `hook-failed`). Recorded on `event.data`, it
 * names WHERE the signal came from so the audit trail distinguishes an
 * operator-hook outcome from the wave agent's own outcome.
 *
 * @typedef {Object} HookEventData
 * @property {string} point    - lifecycle point that fired (e.g. 'post-wave')
 * @property {string} hook     - the hook script path that produced the signal
 * @property {string} outcome  - the outcome token (one of the fixed vocabulary)
 * @property {'hook'} source   - provenance tag; always the literal 'hook'
 */

/**
 * OPTIONAL evidence payload a `wave-attempt` event's `data` MAY carry alongside
 * the existing `{ wave, outcome, usage }` keys. Both fields are DATA-ONLY: no
 * fold in this module reads them, and a wave result that carries neither appends
 * an event byte-identical to today's (the keys are omitted entirely, never
 * written as null or as an empty collection).
 *
 * `tasks` mirrors the per-task self-classification the wave agent reported in its
 * WAVE_RESULT block. `verify` records the verification command a wave ran and
 * whether it passed — a claim ABOUT verification, recorded for audit; it is NOT
 * itself a gate, and nothing in this module treats it as one.
 *
 * @typedef {Object} WaveAttemptEvidence
 * @property {Array<{title: string, status: string}>} [tasks]  - per-task titles +
 *   self-classified statuses, as reported by the wave agent. Omitted when empty.
 * @property {{command: string, status: number, passed: boolean}} [verify] - the
 *   verification command run for the wave, its exit status, and whether it passed.
 *   Omitted when the wave ran no verification command.
 * @property {Array<{kind: string|null, decision: 'allow'|'reject'|'cancelled'}>} [permissions]
 *   - the acp adapter's answers to the agent's session/request_permission calls,
 *   in order: the ACP tool kind (null when the agent sent none) and RAD's
 *   decision. Data-only, like `tasks` and `verify`: no fold reads it. Omitted
 *   when the wave result carries none or an empty array.
 * @property {{adapter: 'command'|'acp'|'sdk', model?: string}} [agent] - the
 *   adapter kind that ran the attempt and the model applied to it (`model`
 *   omitted when none applies). Data-only, like `tasks` and `verify`: no fold
 *   reads it except `providerSpend`. Omitted when the spine had no agent identity.
 */

/**
 * Derived lifecycle phase. Ordered from earliest to terminal.
 *
 * @typedef {('researched'|'planned'|'approved'|'in-progress'|'delivered'|'done')} Phase
 */

/**
 * StateStore — the state machine's persistence. Append-only; `append()` is the
 * only mutation in the system. Reads are pure folds over the event log.
 *
 * @typedef {Object} StateStore
 * @property {(feature: string) => Phase}        phase   - derived current phase
 * @property {(feature: string) => (Object|null)} plan   - structured plan, or null
 * @property {(feature: string) => Event[]}      history - full who/when/why trail
 * @property {(event: Event) => void}            append  - validate + persist one event
 * @property {(feature: string, name: string) => Object} gate - deterministic gate predicate
 * @property {(filter?: Object) => Object[]}     list    - feature states, no per-branch fan-out
 */

/**
 * ArtifactStore — the documents (plan.md, research.md, execution log). Git's job.
 *
 * @typedef {Object} ArtifactStore
 * @property {(feature: string, name: string) => (string|null)} read  - read a document
 * @property {(feature: string, name: string, content: string) => void} write - write a document
 */

/**
 * Maps the event type that *establishes* a phase to that phase. The fold takes
 * the latest (highest-ranked) phase any event in the history implies.
 */
const PHASE_BY_TYPE = {
  'research-created': 'researched',
  'plan-created': 'planned',
  approved: 'approved',
  'deliver-started': 'in-progress',
  'wave-attempt': 'in-progress',
  'wave-complete': 'in-progress',
  'wave-failed': 'in-progress',
  'revision-requested': 'in-progress',
  // Hook lifecycle events observe a wave in flight — same phase as the wave
  // events they sit beside (consistent with wave-attempt / wave-complete).
  'hook-observed': 'in-progress',
  'hook-veto': 'in-progress',
  'hook-failed': 'in-progress',
  'pr-opened': 'delivered',
  landed: 'delivered',
  done: 'done',
  // `architecture-approved` and `capture-failed` are audit-only: like
  // owner-claimed/owner-released they are DELIBERATELY ABSENT from PHASE_BY_TYPE
  // so they establish no phase and the fold is unaffected. (Listed here in a
  // comment, not as keys, on purpose.) `capture-failed` in particular records a
  // fail-open degradation of prompt enrichment — adding it as a key would let a
  // non-decision move a feature's phase. `deliver-stopped` is likewise
  // audit-only and deliberately absent: it records HOW a run ended, and keying
  // it would give a stopped run a phase and could block a re-run's appends.
  // `run-resumed` is audit-only for the same reason: it records the operator
  // context a resume answered with, and must never move a feature's phase.
  // `push-check-unavailable` is audit-only too: it records that the push guard
  // could not read the default tip, and must never move a feature's phase.
  // `run-prepared` is audit-only as well: it records what the prepare step did
  // (merge/commit/push), and must never move a feature's phase.
};

/** Phase ordering — earliest first; later phases dominate in the fold. */
const PHASE_ORDER = [
  'researched',
  'planned',
  'approved',
  'in-progress',
  'delivered',
  'done',
];

const rank = (phase) => PHASE_ORDER.indexOf(phase);

/**
 * Compute just the derived phase from an event history. Pure.
 *
 * @param {Event[]} history
 * @returns {(Phase|null)} the highest-ranked phase any event implies, or null when empty
 */
export function phaseOf(history) {
  let phase = null;
  for (const event of history) {
    const candidate = PHASE_BY_TYPE[event.type];
    if (candidate === undefined) continue;
    if (phase === null || rank(candidate) > rank(phase)) {
      phase = candidate;
    }
  }
  return phase;
}

/**
 * Pure fold over an array of events → derived state.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ phase: (Phase|null), markers: string[], approvals: Array<{actor: string, ts: string, role?: string, recordedBy?: string}> }}
 */
export function reduce(history) {
  if (!Array.isArray(history)) {
    throw new TypeError('reduce(history): history must be an array of events');
  }

  const markers = new Set();
  const approvals = [];

  for (const event of history) {
    // A marker per event type observed — the set of facts the log implies.
    markers.add(event.type);

    if (event.type === 'approved') {
      // Only include optional fields when present, so a direct approval carries no
      // undefined-valued keys — the public shape is the *absence* of the key.
      const approval = { actor: event.actor, ts: event.ts };
      if (event.role !== undefined) approval.role = event.role;
      if (event.recordedBy !== undefined) approval.recordedBy = event.recordedBy;
      approvals.push(approval);
    }
  }

  return {
    phase: phaseOf(history),
    markers: [...markers],
    approvals,
  };
}

/**
 * Pure fold over an event history → the set of wave numbers that have already
 * advanced (have a `wave-complete` event). Used by the deliver spine to resume
 * after a crash: an already-completed wave is skipped, never re-run.
 *
 * Keys STRICTLY off `wave-complete` — a wave that only logged `wave-attempt`
 * but never advanced is NOT included, so a mid-wave crash resumes that wave.
 * Tolerates empty/partial/missing history; never throws on null/undefined.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {Set<number>} wave numbers (data.wave) of completed waves
 */
export function resumeFrom(history) {
  const completed = new Set();
  if (!Array.isArray(history)) return completed;
  for (const event of history) {
    // Only a numeric data.wave counts — the spine stores wave.n as a number, so
    // a missing or string-typed wave id (corrupted event) must NOT enter the set
    // (a string '3' would never match the numeric wave.n and would mis-skip).
    if (
      event &&
      event.type === 'wave-complete' &&
      event.data &&
      typeof event.data.wave === 'number'
    ) {
      completed.add(event.data.wave);
    }
  }
  return completed;
}

/**
 * Pure fold over an event history → the summed token usage across all
 * `wave-attempt` events that carry a `data.usage` object. Usage is OPTIONAL and
 * ADDITIVE: legacy attempts (and adapters that emit no usage) simply contribute
 * nothing, so a history with no usage folds to all-zeros without error. Intended
 * for the insights layer to report per-feature cost.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ input: number, output: number, total: number }}
 */
export function totalUsage(history) {
  const sum = { input: 0, output: 0, total: 0 };
  if (!Array.isArray(history)) return sum;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  for (const event of history) {
    if (
      event &&
      event.type === 'wave-attempt' &&
      event.data &&
      event.data.usage &&
      typeof event.data.usage === 'object'
    ) {
      const u = event.data.usage;
      sum.input += num(u.input);
      sum.output += num(u.output);
      // Prefer an explicit total; fall back to input + output for the event.
      sum.total += Number.isFinite(u.total) ? u.total : num(u.input) + num(u.output);
    }
  }
  return sum;
}

// ── Insights read helpers (appended; pure folds, no I/O) ─────────────────────
// The outcome vocabulary is the frozen 7-outcome set owned by matrix.yaml and
// mirrored by hook-runner.js. We IMPORT hook-runner's exported set rather than
// duplicating it, so the vocabulary has exactly two declarations repo-wide
// (matrix.yaml + hook-runner.js) and this module can never drift from them.
// hook-runner.js has no module-scope side effects, so the import stays pure.
import { OUTCOME_VOCAB } from './hook-runner.js';

/**
 * Pure fold over an event history → counts of TERMINAL wave outcomes keyed by
 * the frozen 7-outcome vocabulary (success | fail-tests | fail-scope |
 * fail-protocol | fail-timeout | no-changes | abort-user), plus an `unknown`
 * bucket and a `total`.
 *
 * Why attempts, not wave-complete: the spine records the resolved outcome ONLY
 * on `wave-attempt` (`data.outcome`); `wave-complete` carries `data: { wave }`
 * alone and is IGNORED here. `wave-attempt` events are grouped into (feature,
 * wave) pairs (the same grouping `waveReliability` uses) and each pair
 * contributes exactly ONE count: the outcome of its LAST attempt in history
 * order. So `total` equals the number of pairs, and a retried wave counts once,
 * by how it ended. A missing or out-of-vocabulary last outcome is bucketed as
 * `unknown` (never skipped, never thrown). Attempts lacking a string `feature`
 * or a finite numeric `data.wave` cannot be placed in a pair and contribute
 * nothing. Zeroed shape on [] / null / non-array / wave-attempt-free input.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ success: number, 'fail-tests': number, 'fail-scope': number,
 *   'fail-protocol': number, 'fail-timeout': number, 'no-changes': number,
 *   'abort-user': number, unknown: number, total: number }}
 */
export function outcomeCounts(history) {
  const counts = {};
  for (const outcome of OUTCOME_VOCAB) counts[outcome] = 0;
  counts.unknown = 0;
  counts.total = 0;
  if (!Array.isArray(history)) return counts;
  for (const pair of collectWavePairs(history).values()) {
    counts.total += 1;
    const outcome = pair.lastOutcome;
    if (outcome !== null && OUTCOME_VOCAB.has(outcome)) {
      counts[outcome] += 1;
    } else {
      counts.unknown += 1;
    }
  }
  return counts;
}

/**
 * Pure fold over an event history → counts of `wave-failed` events keyed by
 * `data.reason`, plus a `total`. Reasons are FREE-FORM keys as recorded by the
 * spine (`token-budget`, `doom-loop`, `budget-exhausted`, hook reasons, …) —
 * this fold does not validate them against any vocabulary. Reason is OPTIONAL
 * on the wire: the matrix abort/surface terminal records `data: { wave, action }`
 * with no reason, so a missing or non-string reason is BUCKETED AS `unknown` —
 * the total always equals the number of wave-failed events seen.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ total: number, reasons: Object<string, number> }}
 */
export function failReasonCounts(history) {
  const counts = { total: 0, reasons: {} };
  if (!Array.isArray(history)) return counts;
  for (const event of history) {
    if (!event || event.type !== 'wave-failed') continue;
    counts.total += 1;
    const reason =
      event.data && typeof event.data.reason === 'string' && event.data.reason !== ''
        ? event.data.reason
        : 'unknown';
    counts.reasons[reason] = (counts.reasons[reason] || 0) + 1;
  }
  return counts;
}

/**
 * Pure fold over an event history → per-wave `wave-attempt` counts. `perWave`
 * is keyed by `String(data.wave)`; `total` counts EVERY wave-attempt event
 * (legacy attempts with a missing or non-numeric `data.wave` still count toward
 * the total but establish no per-wave key); `retriedWaves` is the number of
 * waves observed with more than one attempt. A history with no attempts folds
 * to the zeroed shape without error.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ total: number, retriedWaves: number, perWave: Object<string, number> }}
 */
export function retryCounts(history) {
  const out = { total: 0, retriedWaves: 0, perWave: {} };
  if (!Array.isArray(history)) return out;
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt') continue;
    out.total += 1;
    const wave = event.data ? event.data.wave : undefined;
    if (typeof wave === 'number' && Number.isFinite(wave)) {
      const key = String(wave);
      out.perWave[key] = (out.perWave[key] || 0) + 1;
    }
  }
  out.retriedWaves = Object.values(out.perWave).filter((n) => n > 1).length;
  return out;
}

/**
 * Pure fold over an event history → hook-veto activity. `vetoes` counts
 * `hook-veto` events (the runner's dedicated veto record). `vetoedAttempts`
 * SEPARATELY counts `wave-attempt` events carrying hook-veto provenance
 * (`data.source === 'hook'`, per the spine's post-wave veto tagging with
 * source/point/hook) — they are NOT folded into `vetoes`, because a post-wave
 * veto emits BOTH a hook-veto event and a provenance-tagged attempt, and
 * folding them together would double-count. Provenance fields are OPTIONAL:
 * untagged attempts contribute nothing.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ vetoes: number, vetoedAttempts: number }}
 */
export function hookVetoCounts(history) {
  const out = { vetoes: 0, vetoedAttempts: 0 };
  if (!Array.isArray(history)) return out;
  for (const event of history) {
    if (!event) continue;
    if (event.type === 'hook-veto') {
      out.vetoes += 1;
    } else if (event.type === 'wave-attempt' && event.data && event.data.source === 'hook') {
      out.vetoedAttempts += 1;
    }
  }
  return out;
}

// The per-task blocked statuses a wave agent may self-classify with (the
// WAVE_RESULT task `status` vocabulary, docs/rad-wave-contract.md). Only these
// three are bucketed; complete / done_with_concerns / anything else is ignored.
const BLOCKED_TASK_STATUSES = ['blocked_code', 'blocked_spec', 'blocked_intent'];

/**
 * Pure fold over an event history → per-task blocked-reason distribution read
 * from `wave-attempt` events' OPTIONAL `data.tasks` array. Each task whose
 * `status` is one of BLOCKED_TASK_STATUSES increments its bucket.
 * `enrichedAttempts` counts attempts that carried a non-empty `tasks` array, so
 * callers can tell "no blocked tasks" (enrichedAttempts > 0, zero buckets) from
 * "no enriched events at all" (enrichedAttempts === 0). Legacy attempts (no
 * `tasks`), malformed task entries, and non-array input contribute nothing.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ blocked_code: number, blocked_spec: number, blocked_intent: number,
 *   enrichedAttempts: number }}
 */
export function blockedReasonCounts(history) {
  const out = { enrichedAttempts: 0 };
  for (const status of BLOCKED_TASK_STATUSES) out[status] = 0;
  if (!Array.isArray(history)) return out;
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt' || !event.data) continue;
    const tasks = event.data.tasks;
    if (!Array.isArray(tasks) || tasks.length === 0) continue;
    out.enrichedAttempts += 1;
    for (const task of tasks) {
      const status = task && typeof task.status === 'string' ? task.status : null;
      if (status !== null && BLOCKED_TASK_STATUSES.includes(status)) out[status] += 1;
    }
  }
  return out;
}

// Default floor for fileFailureCounts: a file must accumulate blocked tasks in
// at least this many DISTINCT features before it is reported. One feature's
// failures say more about that plan than about the region of code it touched.
export const FILE_FAILURE_MIN_FEATURES = 2;

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** Distinct string paths declared for a task title, or [] if none/malformed. */
function declaredPaths(taskFiles, title) {
  if (!hasOwn(taskFiles, title) || !Array.isArray(taskFiles[title])) return [];
  return [...new Set(taskFiles[title].filter((p) => typeof p === 'string' && p !== ''))];
}

/** Accumulate path -> { failures, features:Set } from blocked tasks in history. */
function collectFileFailures(history, taskFiles) {
  const byFile = new Map();
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt' || !event.data) continue;
    if (typeof event.feature !== 'string' || event.feature === '') continue;
    const tasks = event.data.tasks;
    if (!Array.isArray(tasks)) continue;
    for (const task of tasks) {
      if (!task || !BLOCKED_TASK_STATUSES.includes(task.status) || typeof task.title !== 'string') continue;
      for (const path of declaredPaths(taskFiles, task.title)) {
        const entry = byFile.get(path) || { failures: 0, features: new Set() };
        entry.failures += 1;
        entry.features.add(event.feature);
        byFile.set(path, entry);
      }
    }
  }
  return byFile;
}

/**
 * Pure fold over an event history → per-FILE blocked-task counts, aggregated
 * across features. A "failure" is one task in a `wave-attempt`'s OPTIONAL
 * `data.tasks` whose status is in BLOCKED_TASK_STATUSES; it is attributed to
 * every path the CALLER's `taskFiles` mapping declares for that task title (the
 * fold never reads plan docs — it stays filesystem-free). Attempts with no
 * `tasks` (legacy/unenriched) cannot be attributed to a file and contribute
 * nothing; neither do tasks whose title is absent from `taskFiles`, nor events
 * lacking a string `feature` (a failure that cannot be placed in a feature
 * cannot count toward the cross-feature floor). `features` is the sorted list
 * of distinct feature names. Files seen in fewer than `minFeatures` features
 * are excluded from `files` and counted in `belowFloor`. Zeroed shape on
 * non-array history or missing/non-object taskFiles; never throws.
 *
 * Per-file counts are a CODE-LEGIBILITY signal about that region of the code,
 * not a verdict on agent performance (#93).
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @param {Object<string,string[]>} taskFiles - task title -> declared File: paths
 * @param {number} [minFeatures] - positive-integer floor; anything else → FILE_FAILURE_MIN_FEATURES
 * @returns {{ files: Object<string,{ failures: number, features: string[] }>,
 *   belowFloor: number, minFeatures: number }}
 */
export function fileFailureCounts(history, taskFiles, minFeatures = FILE_FAILURE_MIN_FEATURES) {
  const floor = Number.isInteger(minFeatures) && minFeatures > 0 ? minFeatures : FILE_FAILURE_MIN_FEATURES;
  const out = { files: {}, belowFloor: 0, minFeatures: floor };
  if (!Array.isArray(history) || !taskFiles || typeof taskFiles !== 'object' || Array.isArray(taskFiles)) {
    return out;
  }
  const byFile = collectFileFailures(history, taskFiles);
  for (const path of [...byFile.keys()].sort()) {
    const { failures, features } = byFile.get(path);
    if (features.size < floor) {
      out.belowFloor += 1;
    } else {
      out.files[path] = { failures, features: [...features].sort() };
    }
  }
  return out;
}

/**
 * Group `wave-attempt` events into (feature, wave) pairs, in history order.
 * Reads ONLY `type`, `feature`, `data.wave`, and `data.outcome` — never `usage`.
 * `firstOutcome` is fixed by the pair's first attempt; `lastOutcome` is
 * overwritten by every attempt, so it ends as the pair's terminal outcome.
 * @returns {Map<string,{ wave: string, feature: string, attempts: number,
 *   firstOutcome: string|null, lastOutcome: string|null }>}
 */
function collectWavePairs(history) {
  const pairs = new Map();
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt' || !event.data) continue;
    if (typeof event.feature !== 'string' || event.feature === '') continue;
    const wave = event.data.wave;
    if (typeof wave !== 'number' || !Number.isFinite(wave)) continue;
    const key = JSON.stringify([event.feature, wave]);
    const outcome = typeof event.data.outcome === 'string' ? event.data.outcome : null;
    let pair = pairs.get(key);
    if (!pair) {
      pair = { wave: String(wave), feature: event.feature, attempts: 0, firstOutcome: outcome, lastOutcome: null };
      pairs.set(key, pair);
    }
    pair.attempts += 1;
    pair.lastOutcome = outcome;
  }
  return pairs;
}

/**
 * Pure fold over an event history → per-WAVE-POSITION reliability counts, the
 * raw material for first-attempt success rate and retry rate. Counting is
 * deterministic and carries its sample size alongside every figure; NO
 * threshold or minimum-history floor is applied here (a single-feature history
 * reports its true n — suppression is the caller's presentation decision).
 *
 * A "pair" is one (feature, wave) combination observed in `wave-attempt`
 * events, spanning every deliver run of that feature (a resumed wave's later
 * attempts extend the same pair). Hook-vetoed attempts are attempts too.
 * `perPosition` is keyed by `String(data.wave)`; for each position:
 *   - `samples`             — number of (feature, wave) pairs observed there
 *   - `attempts`            — total `wave-attempt` events at that position
 *   - `firstAttemptSuccess` — pairs whose FIRST attempt (history order) had
 *                             `data.outcome === 'success'`
 *   - `retried`             — pairs with more than one attempt
 * `features` is the number of distinct features contributing at least one pair.
 * Attempts lacking a string `feature` or a finite numeric `data.wave` cannot be
 * placed in a pair and contribute nothing. The fold deliberately never reads
 * `data.usage`: recorded input tokens are the uncached remainder, so spend is not
 * comparable across waves (#63/#121). Zeroed shape on [] / null / non-array /
 * wave-attempt-free input; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ perPosition: Object<string,{ attempts: number, firstAttemptSuccess: number,
 *   retried: number, samples: number }>, features: number }}
 */
export function waveReliability(history) {
  const out = { perPosition: {}, features: 0 };
  if (!Array.isArray(history)) return out;
  const features = new Set();
  for (const pair of collectWavePairs(history).values()) {
    features.add(pair.feature);
    const slot = out.perPosition[pair.wave] || { attempts: 0, firstAttemptSuccess: 0, retried: 0, samples: 0 };
    slot.samples += 1;
    slot.attempts += pair.attempts;
    if (pair.firstOutcome === 'success') slot.firstAttemptSuccess += 1;
    if (pair.attempts > 1) slot.retried += 1;
    out.perPosition[pair.wave] = slot;
  }
  out.features = features.size;
  return out;
}

/**
 * Pure fold over an event history → counts of `wave-attempt` events keyed by
 * `data.outcome` across the frozen 7-outcome vocabulary, plus `unknown` and
 * `total`, and per outcome the DISTINCT features that recorded it.
 *
 * Why attempts, not wave-complete: the spine records the resolved outcome ONLY
 * on `wave-attempt` (`data.outcome`); `wave-complete` carries `data: { wave }`
 * alone, so it cannot carry a failure outcome on a real spine log.
 * Every attempt counts (a retried wave contributes one entry per attempt) —
 * unlike `outcomeCounts`, which counts only each (feature, wave) pair's LAST
 * attempt. A
 * missing or out-of-vocabulary outcome is bucketed as `unknown`, same as
 * `outcomeCounts`. `features[outcome]` lists string `feature` values in
 * first-seen order; an attempt with no string feature is counted but names no
 * feature. Never reads `data.usage`. Zeroed shape on [] / null / non-array /
 * wave-attempt-free input; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ counts: Object<string, number>, features: Object<string, string[]> }}
 */
export function attemptOutcomeCounts(history) {
  const counts = {};
  for (const outcome of OUTCOME_VOCAB) counts[outcome] = 0;
  counts.unknown = 0;
  counts.total = 0;
  const features = {};
  if (!Array.isArray(history)) return { counts, features };
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt') continue;
    counts.total += 1;
    const raw = event.data && typeof event.data.outcome === 'string' ? event.data.outcome : null;
    const outcome = raw !== null && OUTCOME_VOCAB.has(raw) ? raw : 'unknown';
    counts[outcome] += 1;
    if (typeof event.feature !== 'string' || event.feature === '') continue;
    const seen = features[outcome] || (features[outcome] = []);
    if (!seen.includes(event.feature)) seen.push(event.feature);
  }
  return { counts, features };
}

// Code-legibility deficit PROXIES (#93) read from wave-attempt task evidence.
// Each names a hypothesis about the code region a task touched, not a verdict
// on the agent that ran it.
export const DEFICITS = Object.freeze(['opaqueAbstraction', 'missingDocumentation', 'insufficientTesting']);

// Task statuses that count as "reached a passing state" for missingDocumentation.
const PASSING_TASK_STATUSES = ['complete', 'done_with_concerns'];
const FAIL_TESTS_OUTCOME = 'fail-tests';
const DOC_FAILED = 'failed';
const DOC_ATTRIBUTED = 'attributed';

/**
 * missingDocumentation state machine for one (feature, wave, title) key: a
 * non-passing status arms it, a later passing status fires it exactly once.
 */
function docRecovered(docState, key, status) {
  const prior = docState.get(key);
  if (!PASSING_TASK_STATUSES.includes(status)) {
    if (prior === undefined) docState.set(key, DOC_FAILED);
    return false;
  }
  if (prior !== DOC_FAILED) return false;
  docState.set(key, DOC_ATTRIBUTED);
  return true;
}

/** Deficit records ({ title, deficits }) for one enriched, placeable attempt. */
function attemptDeficitRecords(event, docState) {
  const failTests = event.data.outcome === FAIL_TESTS_OUTCOME;
  const records = [];
  for (const task of event.data.tasks) {
    if (!task || typeof task.title !== 'string') continue;
    const status = typeof task.status === 'string' ? task.status : null;
    const deficits = [];
    if (status === 'blocked_code') deficits.push('opaqueAbstraction');
    const docKey = JSON.stringify([event.feature, event.data.wave, task.title]);
    if (docRecovered(docState, docKey, status)) deficits.push('missingDocumentation');
    if (failTests) deficits.push('insufficientTesting');
    if (deficits.length > 0) records.push({ title: task.title, deficits });
  }
  return records;
}

/** Add one record's deficits to every path its title declares. */
function attributeRecord(byFile, paths, record, feature, waveLabel) {
  for (const path of paths) {
    const perDeficit = byFile.get(path) || new Map();
    for (const deficit of record.deficits) {
      const entry = perDeficit.get(deficit) || { features: new Set(), waves: new Set(), attempts: 0 };
      entry.features.add(feature);
      entry.waves.add(waveLabel);
      entry.attempts += 1;
      perDeficit.set(deficit, entry);
    }
    byFile.set(path, perDeficit);
  }
}

/**
 * Walk history once → path -> deficit -> evidence, plus the unattributable and
 * unenriched counters. Placement matches collectWavePairs: an attempt needs a
 * string `feature` and a finite numeric `data.wave` to contribute anything.
 */
function collectDeficitEvidence(history, taskFiles) {
  const acc = { byFile: new Map(), unattributable: 0, unenriched: 0 };
  const docState = new Map();
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt' || !event.data) continue;
    if (typeof event.feature !== 'string' || event.feature === '') continue;
    if (typeof event.data.wave !== 'number' || !Number.isFinite(event.data.wave)) continue;
    if (!Array.isArray(event.data.tasks)) {
      acc.unenriched += 1;
      continue;
    }
    const waveLabel = `${event.feature}#${event.data.wave}`;
    for (const record of attemptDeficitRecords(event, docState)) {
      if (!hasOwn(taskFiles, record.title)) {
        acc.unattributable += 1;
        continue;
      }
      attributeRecord(acc.byFile, declaredPaths(taskFiles, record.title), record, event.feature, waveLabel);
    }
  }
  return acc;
}

/** Qualifying deficits for one file (each floored independently), or null. */
function flooredDeficits(perDeficit, floor) {
  const out = {};
  for (const deficit of DEFICITS) {
    const entry = perDeficit.get(deficit);
    if (!entry || entry.features.size < floor) continue;
    out[deficit] = { features: [...entry.features].sort(), waves: [...entry.waves].sort(), attempts: entry.attempts };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Pure fold over an event history → per-FILE code-legibility deficit PROXIES
 * (#93), aggregated across features. These are PROXIES — hypotheses about the
 * region of code a task touched — and a code-legibility signal, NOT a verdict
 * on agent performance. Records come from `wave-attempt` `data.tasks` joined to
 * the CALLER's `taskFiles` (task title -> declared File: paths; the fold never
 * reads plan docs):
 *   - opaqueAbstraction    — a task self-classified `blocked_code`.
 *   - missingDocumentation — a (feature, wave, title) that was non-passing on an
 *     earlier attempt and later reached complete/done_with_concerns (one record,
 *     at the passing attempt).
 *   - insufficientTesting  — every task listed in an attempt whose
 *     `data.outcome` is `fail-tests`.
 * Per (file, deficit): sorted distinct `features`, sorted distinct `waves`
 * ("<feature>#<wave>"), and `attempts` (contributing records). Each deficit is
 * floored INDEPENDENTLY at `minFeatures` distinct features; a file with no
 * qualifying deficit is omitted and counted in `belowFloor`. `unattributable`
 * counts contributing task records whose title has no `taskFiles` entry;
 * `unenriched` counts placeable attempts with no `tasks` array. Attempts lacking
 * a string `feature` or finite numeric `data.wave` contribute nothing. Zeroed
 * shape on non-array history or non-object taskFiles; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @param {Object<string,string[]>} taskFiles - task title -> declared File: paths
 * @param {number} [minFeatures] - positive-integer floor; anything else → FILE_FAILURE_MIN_FEATURES
 * @returns {{ files: Object<string, Object<string, { features: string[], waves: string[],
 *   attempts: number }>>, unattributable: number, unenriched: number,
 *   belowFloor: number, minFeatures: number }}
 */
export function fileDeficitSignals(history, taskFiles, minFeatures = FILE_FAILURE_MIN_FEATURES) {
  const floor = Number.isInteger(minFeatures) && minFeatures > 0 ? minFeatures : FILE_FAILURE_MIN_FEATURES;
  const out = { files: {}, unattributable: 0, unenriched: 0, belowFloor: 0, minFeatures: floor };
  if (!Array.isArray(history) || !taskFiles || typeof taskFiles !== 'object' || Array.isArray(taskFiles)) {
    return out;
  }
  const { byFile, unattributable, unenriched } = collectDeficitEvidence(history, taskFiles);
  out.unattributable = unattributable;
  out.unenriched = unenriched;
  for (const path of [...byFile.keys()].sort()) {
    const deficits = flooredDeficits(byFile.get(path), floor);
    if (deficits === null) out.belowFloor += 1;
    else out.files[path] = deficits;
  }
  return out;
}

/**
 * Plan-time forecast: the deficit PROXIES `fileDeficitSignals` reported for the
 * given paths — a code-legibility signal (#93) about the regions a plan will
 * touch, NOT a verdict on agent performance or a prediction of failure. Returns
 * one entry per path present in `signals.files`, in input order (duplicates and
 * no-signal paths dropped). Non-object signals or non-array paths → []; never
 * throws.
 *
 * @param {{ files: Object<string, Object> }} signals - a fileDeficitSignals result
 * @param {string[]} paths - paths the plan declares
 * @returns {Array<{ path: string, deficits: Object }>}
 */
export function forecastForPaths(signals, paths) {
  if (!signals || typeof signals !== 'object' || !Array.isArray(paths)) return [];
  const files = signals.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return [];
  const out = [];
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || seen.has(path) || !hasOwn(files, path)) continue;
    seen.add(path);
    out.push({ path, deficits: files[path] });
  }
  return out;
}

/** A usage field is reportable iff it is a finite, non-negative number. */
const isTokenCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Cache-hit ratio: cacheRead / (input + cacheRead), or null on a 0 denominator. */
function cacheRatio(cacheRead, input) {
  const denominator = input + cacheRead;
  return denominator === 0 ? null : cacheRead / denominator;
}

/**
 * Pure fold over an event history → per-attempt prompt-cache hit readout, read
 * ONLY from `wave-attempt` `data.usage.cacheRead` / `data.usage.input` (the
 * optional cache fields `normalizeUsage` carries since #121).
 *
 * Attempts are placed by (feature, wave) exactly as `collectWavePairs` places
 * them: an attempt lacking a string `feature` or a finite numeric `data.wave`
 * cannot be placed and is SKIPPED entirely (neither listed nor counted in
 * `withoutCache`). `attempt` is the 1-based ordinal of that attempt within its
 * (feature, wave) in history order — every placeable attempt advances the
 * ordinal, including ones that report no cache data, so the number matches the
 * real retry count. A placeable attempt whose `cacheRead` is absent, non-finite,
 * or negative (every legacy event) is counted in `withoutCache` and not listed.
 * A missing/invalid `input` is treated as 0. `ratio` is
 * `cacheRead / (input + cacheRead)`, or `null` when that denominator is 0.
 * `totals` sums `cacheRead` and `input` over the LISTED attempts only. Zeroed
 * shape on [] / null / non-array input; never mutates input.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ attempts: Array<{ feature: string, wave: number, attempt: number,
 *   cacheRead: number, input: number, ratio: number|null }>,
 *   totals: { cacheRead: number, input: number }, withoutCache: number }}
 */
export function cacheUsage(history) {
  const out = { attempts: [], totals: { cacheRead: 0, input: 0 }, withoutCache: 0 };
  if (!Array.isArray(history)) return out;
  const ordinals = new Map();
  for (const event of history) {
    if (!event || event.type !== 'wave-attempt' || !event.data) continue;
    if (typeof event.feature !== 'string' || event.feature === '') continue;
    const wave = event.data.wave;
    if (typeof wave !== 'number' || !Number.isFinite(wave)) continue;
    const key = JSON.stringify([event.feature, wave]);
    const attempt = (ordinals.get(key) || 0) + 1;
    ordinals.set(key, attempt);
    const usage = event.data.usage && typeof event.data.usage === 'object' ? event.data.usage : {};
    if (!isTokenCount(usage.cacheRead)) {
      out.withoutCache += 1;
      continue;
    }
    const input = isTokenCount(usage.input) ? usage.input : 0;
    const { cacheRead } = usage;
    out.attempts.push({ feature: event.feature, wave, attempt, cacheRead, input, ratio: cacheRatio(cacheRead, input) });
    out.totals.cacheRead += cacheRead;
    out.totals.input += input;
  }
  return out;
}

// ── Model-tier spend + advisories (appended; pure folds, no I/O) ─────────────

/** A group whose retried/waves ratio reaches this rate is advised to upgrade. */
export const UPGRADE_RETRY_RATE = 0.5;
/** Model label for a wave that recorded `wave-started` but declared no model. */
const MODEL_DEFAULT = 'default';
/** Model label for a legacy wave with no `wave-started` (model is unknowable). */
const MODEL_UNRECORDED = 'unrecorded';
/** Usage fields summed into a wave's token spend (cache fields are optional). */
const TIER_TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];

/** (feature, wave) join key for a tier event, or null when it cannot be placed. */
function tierKeyOf(event) {
  if (!event || typeof event !== 'object' || !event.data || typeof event.data !== 'object') return null;
  if (event.type !== 'wave-started' && event.type !== 'wave-attempt') return null;
  if (typeof event.feature !== 'string' || event.feature === '') return null;
  const wave = event.data.wave;
  if (typeof wave !== 'number' || !Number.isFinite(wave)) return null;
  return JSON.stringify([event.feature, wave]);
}

/** A reported usage object, or null (absent / null / non-object / array). */
const usageOf = (data) =>
  data.usage && typeof data.usage === 'object' && !Array.isArray(data.usage) ? data.usage : null;

/** Record one placeable tier event onto its (feature, wave) accumulator. */
function addTierEvent(wave, data, type) {
  if (type === 'wave-started') {
    wave.started = true;
    if (wave.model === null && typeof data.model === 'string' && data.model !== '') wave.model = data.model;
    return;
  }
  const ordinal = Number.isInteger(data.attempt) && data.attempt > 0 ? data.attempt : null;
  const outcome = typeof data.outcome === 'string' ? data.outcome : null;
  wave.attempts.push({ ordinal, outcome, usage: usageOf(data) });
}

/** Join wave-started + wave-attempt events per (feature, wave), history order. */
function collectTierWaves(history) {
  const waves = new Map();
  for (const event of history) {
    const key = tierKeyOf(event);
    if (key === null) continue;
    let wave = waves.get(key);
    if (!wave) {
      wave = { feature: event.feature, started: false, model: null, attempts: [] };
      waves.set(key, wave);
    }
    addTierEvent(wave, event.data, event.type);
  }
  return waves;
}

/** Declared model, else 'default' when started without one, else 'unrecorded'. */
const tierModelOf = (wave) => wave.model ?? (wave.started ? MODEL_DEFAULT : MODEL_UNRECORDED);

/** Outcome of the lowest explicit attempt; first in log order when none carry one. */
function firstAttemptOutcome(attempts) {
  let first = attempts[0];
  for (const a of attempts) {
    if (a.ordinal !== null && (first.ordinal === null || a.ordinal < first.ordinal)) first = a;
  }
  return first.outcome;
}

/** Summed token spend over every attempt, or null when any attempt lacks usage. */
function waveTokens(attempts) {
  let sum = 0;
  for (const { usage } of attempts) {
    if (usage === null) return null;
    for (const field of TIER_TOKEN_FIELDS) if (isTokenCount(usage[field])) sum += usage[field];
  }
  return sum;
}

/** Fold one joined wave into its model group (feature sets are sized later). */
function addWaveToGroup(groups, wave) {
  const model = tierModelOf(wave);
  const group = groups[model] ||
    (groups[model] = { waves: 0, features: new Set(), firstAttemptSuccess: 0, retried: 0, tokens: 0, unknownUsage: 0 });
  group.waves += 1;
  group.features.add(wave.feature);
  if (firstAttemptOutcome(wave.attempts) === 'success') group.firstAttemptSuccess += 1;
  if (wave.attempts.length > 1) group.retried += 1;
  const tokens = waveTokens(wave.attempts);
  if (tokens === null) group.unknownUsage += 1;
  else group.tokens += tokens;
}

/**
 * Pure fold over an event history → per-MODEL wave spend and reliability, the
 * raw material for model-tier advisories. Waves are joined on (feature, wave)
 * across `wave-started` and `wave-attempt`; only a pair with at least one
 * `wave-attempt` is a wave (a crash-orphaned `wave-started` contributes nothing).
 *
 * A wave's model is the first non-empty string `data.model` on any of its
 * `wave-started` events; `'default'` when it has `wave-started` events but none
 * declares a model; `'unrecorded'` when it has no `wave-started` (legacy logs).
 * Per group:
 *   - `waves`               — (feature, wave) pairs in the group
 *   - `features`            — distinct features in the group (a number)
 *   - `firstAttemptSuccess` — waves whose first attempt (lowest positive-integer
 *                             `data.attempt`; log order when none) was 'success'
 *   - `retried`             — waves with more than one `wave-attempt` (the same
 *                             definition as `waveReliability`)
 *   - `tokens`              — input + output + cacheRead + cacheWrite summed over
 *                             waves where EVERY attempt reported a usage object;
 *                             an invalid/absent field on such an attempt counts 0
 *   - `unknownUsage`        — waves with any usage-less attempt; they add nothing
 *                             to `tokens` (unknown spend is never counted as 0)
 * Top-level `features` counts distinct features overall. Malformed events are
 * skipped; `{ groups: {}, features: 0 }` on [] / null / non-array; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ groups: Object<string,{ waves: number, features: number,
 *   firstAttemptSuccess: number, retried: number, tokens: number,
 *   unknownUsage: number }>, features: number }}
 */
export function modelTierSpend(history) {
  const out = { groups: {}, features: 0 };
  if (!Array.isArray(history)) return out;
  const features = new Set();
  for (const wave of collectTierWaves(history).values()) {
    if (wave.attempts.length === 0) continue;
    features.add(wave.feature);
    addWaveToGroup(out.groups, wave);
  }
  for (const group of Object.values(out.groups)) group.features = group.features.size;
  out.features = features.size;
  return out;
}

// ── Provider spend (appended; pure fold, no I/O) ─────────────────────────────

/** Group key for a wave attempt that carries no `agent` tag (legacy logs). */
const PROVIDER_UNKNOWN = 'unknown';
/** Model segment for a tagged attempt that applied no model (e.g. acp). */
const MODEL_NONE = 'none';

const isNonEmptyString = (v) => typeof v === 'string' && v !== '';

/** `adapter/model` key for one attempt; `unknown` when untagged or malformed. */
function providerKeyOf(data) {
  const agent = data.agent;
  if (!agent || typeof agent !== 'object' || !isNonEmptyString(agent.adapter)) return PROVIDER_UNKNOWN;
  return `${agent.adapter}/${isNonEmptyString(agent.model) ? agent.model : MODEL_NONE}`;
}

/** Fold one attempt into its provider group (feature sets are sized later). */
function addProviderAttempt(groups, feature, data) {
  const key = providerKeyOf(data);
  const group = groups[key] ||
    (groups[key] = { attempts: 0, passed: 0, retries: 0, tokens: 0, unknownUsage: 0, features: new Set() });
  group.attempts += 1;
  group.features.add(feature);
  if (data.outcome === 'success') group.passed += 1;
  if (Number.isInteger(data.attempt) && data.attempt > 1) group.retries += 1;
  const usage = usageOf(data);
  if (usage === null) {
    group.unknownUsage += 1;
    return;
  }
  for (const field of TIER_TOKEN_FIELDS) if (isTokenCount(usage[field])) group.tokens += usage[field];
}

/**
 * Pure fold over an event history → per-PROVIDER wave-attempt spend, keyed by
 * `adapter/model` from each `wave-attempt`'s `data.agent`. Attribution is per
 * ATTEMPT, so a resumed run that switched provider splits across groups. An
 * attempt with no (or a malformed) `agent` falls in `unknown`; a tagged attempt
 * with no model falls in `<adapter>/none`. Per group:
 *   - `attempts`     — wave attempts in the group
 *   - `passed`       — attempts whose `outcome` is 'success'
 *   - `retries`      — attempts whose integer `data.attempt` is > 1
 *   - `tokens`       — input + output + cacheRead + cacheWrite over attempts
 *                      that reported a usage object (invalid fields count 0)
 *   - `unknownUsage` — attempts with no usage object; they add nothing to tokens
 *   - `features`     — distinct features in the group (a number)
 * Top-level `features` counts distinct features overall. Events lacking an
 * object `data` or a non-empty string `feature` are skipped;
 * `{ groups: {}, features: 0 }` on [] / null / non-array; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {{ groups: Object<string,{ attempts: number, passed: number,
 *   retries: number, tokens: number, unknownUsage: number, features: number }>,
 *   features: number }}
 */
export function providerSpend(history) {
  const out = { groups: {}, features: 0 };
  if (!Array.isArray(history)) return out;
  const features = new Set();
  for (const event of history) {
    if (!event || typeof event !== 'object' || event.type !== 'wave-attempt') continue;
    if (!event.data || typeof event.data !== 'object' || !isNonEmptyString(event.feature)) continue;
    features.add(event.feature);
    addProviderAttempt(out.groups, event.feature, event.data);
  }
  for (const group of Object.values(out.groups)) group.features = group.features.size;
  out.features = features.size;
  return out;
}

/** A group count is usable iff it is a non-negative integer. */
const isCount = (v) => Number.isInteger(v) && v >= 0;

/** A stats group is usable iff every count is valid and waves is positive. */
const isTierGroup = (g) =>
  g !== null && typeof g === 'object' && g.waves > 0 &&
  ['waves', 'features', 'firstAttemptSuccess', 'retried', 'unknownUsage'].every((k) => isCount(g[k])) &&
  isTokenCount(g.tokens);

/** Advisory kinds a qualifying group earns ('unrecorded' is never advised). */
function tierAdviceKinds(model, group) {
  const kinds = [];
  if (model === MODEL_DEFAULT && group.firstAttemptSuccess === group.waves) kinds.push('downgrade');
  if (group.retried / group.waves >= UPGRADE_RETRY_RATE) kinds.push('upgrade');
  return kinds;
}

/** Locale-independent string order, so advisory sorting is deterministic. */
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** One advisory row; meanTokens is null when no wave in the group has known usage. */
function tierAdvisory(kind, model, group) {
  const known = group.waves - group.unknownUsage;
  const meanTokens = known > 0 ? group.tokens / known : null;
  return { kind, model, features: group.features, waves: group.waves, meanTokens, unknownUsage: group.unknownUsage };
}

/**
 * Pure, deterministic advisories over `modelTierSpend` output. A group is
 * considered only when its `features` >= `minFeatures`; `'unrecorded'` is never
 * advised. `'downgrade'` is emitted only for `'default'` at 100% first-attempt
 * success; `'upgrade'` for any group whose retried/waves >= UPGRADE_RETRY_RATE.
 * `meanTokens` = tokens / (waves - unknownUsage), or null when that is 0.
 * Sorted by kind, then model. [] when none qualify or on malformed stats/opts
 * (minFeatures must be a finite non-negative number); malformed groups are
 * skipped; never throws.
 *
 * @param {{ groups: Object<string, object> }} stats - `modelTierSpend` output
 * @param {{ minFeatures: number }} opts - distinct-feature floor per group
 * @returns {Array<{ kind: 'downgrade'|'upgrade', model: string, features: number,
 *   waves: number, meanTokens: number|null, unknownUsage: number }>}
 */
export function modelTierAdvisories(stats, opts) {
  if (!stats || typeof stats !== 'object' || !stats.groups || typeof stats.groups !== 'object') return [];
  const minFeatures = opts && typeof opts === 'object' ? opts.minFeatures : undefined;
  if (typeof minFeatures !== 'number' || !Number.isFinite(minFeatures) || minFeatures < 0) return [];
  const out = [];
  for (const [model, group] of Object.entries(stats.groups)) {
    if (model === MODEL_UNRECORDED || !isTierGroup(group) || group.features < minFeatures) continue;
    for (const kind of tierAdviceKinds(model, group)) out.push(tierAdvisory(kind, model, group));
  }
  return out.sort((a, b) => compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.model, b.model));
}

// ── Wave-attempt durability read helpers (#119; appended; pure, no I/O) ──────

/** A wave id is usable iff it is a finite number (the spine stores wave.n). */
const waveIdOf = (event) =>
  event && event.data && typeof event.data.wave === 'number' && Number.isFinite(event.data.wave)
    ? event.data.wave
    : null;

/** An explicit attempt ordinal is usable iff it is a positive integer. */
const explicitAttemptOf = (event) => {
  const attempt = event.data.attempt;
  return Number.isInteger(attempt) && attempt > 0 ? attempt : null;
};

/**
 * Ordinal for every placeable `wave-attempt`, by history index: `data.attempt`
 * when a positive integer, else its 1-based order among that wave's attempts.
 * @returns {Map<number,{ wave: number, attempt: number }>}
 */
function attemptOrdinals(history) {
  const byIndex = new Map();
  const perWave = new Map();
  history.forEach((event, index) => {
    if (!event || event.type !== 'wave-attempt') return;
    const wave = waveIdOf(event);
    if (wave === null) return;
    const order = (perWave.get(wave) || 0) + 1;
    perWave.set(wave, order);
    byIndex.set(index, { wave, attempt: explicitAttemptOf(event) ?? order });
  });
  return byIndex;
}

/** True iff some wave-attempt AFTER `start` has the same wave + attempt. */
function hasLaterAttempt(ordinals, start, wave, attempt) {
  for (const [index, ord] of ordinals) {
    if (index > start && ord.wave === wave && ord.attempt === attempt) return true;
  }
  return false;
}

/**
 * Pure fold → every ORPHANED wave attempt: a `wave-started` with no LATER
 * `wave-attempt` of the same wave and attempt ordinal. A wave-attempt's ordinal
 * is `data.attempt` when a positive integer, else (legacy) its 1-based order
 * among that wave's wave-attempts. Events with a non-numeric wave — and
 * `wave-started` events lacking a positive-integer attempt, which no attempt
 * could ever converge — are skipped. Idempotent under convergence: once a
 * matching wave-attempt is appended, the orphan is no longer reported.
 * `[]` on [] / null / non-array input; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {Array<{ wave: number, attempt: number }>} in history order
 */
export function findOrphanAttempts(history) {
  if (!Array.isArray(history)) return [];
  const ordinals = attemptOrdinals(history);
  const orphans = [];
  history.forEach((event, index) => {
    if (!event || event.type !== 'wave-started') return;
    const wave = waveIdOf(event);
    if (wave === null) return;
    const attempt = explicitAttemptOf(event);
    if (attempt === null) return;
    if (!hasLaterAttempt(ordinals, index, wave, attempt)) orphans.push({ wave, attempt });
  });
  return orphans;
}

/**
 * Pure fold → the attempt state a resumed deliver seeds for `wave`: the
 * `wave-attempt` events of that wave occurring AFTER the wave's last
 * `wave-failed` (any reason or action — a terminal resets the count). `attempts`
 * is their count; `lastPrint` is the last one's `data.fingerprint` when a
 * non-empty string, else null (legacy attempts carry none). Zeroed
 * `{ attempts: 0, lastPrint: null }` on [] / null / non-array history or a
 * non-numeric wave; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @param {number} wave - the wave number (data.wave) to seed
 * @returns {{ attempts: number, lastPrint: (string|null) }}
 */
export function priorAttemptState(history, wave) {
  const out = { attempts: 0, lastPrint: null };
  if (!Array.isArray(history) || typeof wave !== 'number' || !Number.isFinite(wave)) return out;
  for (const event of history) {
    if (!event || waveIdOf(event) !== wave) continue;
    if (event.type === 'wave-failed') {
      out.attempts = 0;
      out.lastPrint = null;
    } else if (event.type === 'wave-attempt') {
      out.attempts += 1;
      const print = event.data.fingerprint;
      out.lastPrint = typeof print === 'string' && print !== '' ? print : null;
    }
  }
  return out;
}

/** Event types that mark a feature delivered; each maps to the `delivered` phase. */
export const DELIVERY_MARKER_TYPES = Object.freeze(['pr-opened', 'landed']);

/** True iff `event` is a delivery marker (`pr-opened` or `landed`); false for non-events. */
export function isDeliveryMarker(event) {
  return Boolean(event) && DELIVERY_MARKER_TYPES.includes(event.type);
}

/** Index of the LAST `deliver-started` in `history`, or -1 when there is none. */
function lastDeliverStartedIndex(history) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const event = history[i];
    if (event && event.type === 'deliver-started') return i;
  }
  return -1;
}

/**
 * Pure fold → did the LATEST deliver run evidence completion? True iff there is
 * a `wave-complete` for EVERY wave 1..waveCount ANYWHERE in the history —
 * counted exactly as `resumeFrom` counts them, because a resumed run skips
 * waves a prior run completed, so their evidence precedes the latest
 * `deliver-started` — AND a `pr-opened` AFTER the last `deliver-started` (the
 * current run itself finished and opened the PR, or a `landed` marker). The exit-0 authority for
 * `rad deliver` (#77): a spine `ok` alone is not completion. FAIL-CLOSED: false
 * on a non-array history, a non-positive-integer waveCount, or no
 * `deliver-started`; never throws.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @param {number} waveCount - the plan's wave count (waves numbered 1..N)
 * @returns {boolean}
 */
export function deliverCompleted(history, waveCount) {
  if (!Array.isArray(history) || !Number.isInteger(waveCount) || waveCount < 1) return false;
  const start = lastDeliverStartedIndex(history);
  if (start === -1) return false;
  const completedWaves = resumeFrom(history);
  for (let n = 1; n <= waveCount; n += 1) {
    if (!completedWaves.has(n)) return false;
  }
  return history.slice(start + 1).some(isDeliveryMarker);
}

/** The only stop class that leaves a run dormant, awaiting an operator decision. */
const NEEDS_DECISION_CLASS = 'needs-decision';

/** Index of the LAST `deliver-stopped` in `history`, or -1 when there is none. */
function lastDeliverStoppedIndex(history) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const event = history[i];
    if (event && event.type === 'deliver-stopped') return i;
  }
  return -1;
}

/**
 * Pure fold → the `data` of the LATEST `deliver-stopped` event, or null when
 * the history holds none. Audit read only — a stop carries no authority.
 * Throws on a non-array history: a caller passing a malformed log is a bug,
 * not an "unstopped" run.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {(Object|null)} the latest stop's data, or null
 */
export function latestStop(history) {
  if (!Array.isArray(history)) throw new Error('latestStop: history must be an array');
  const index = lastDeliverStoppedIndex(history);
  return index === -1 ? null : history[index].data;
}

/**
 * Pure fold → the latest stop's `data` unless a delivery marker (`pr-opened` or `landed`) comes after
 * it (the delivery was finished past the stop), then null. Audit read only.
 * `latestStop`/`dormantStop` keep their own semantics. Throws on a non-array
 * history.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {(Object|null)} the still-standing stop's data, or null
 */
export function currentStop(history) {
  if (!Array.isArray(history)) throw new Error('currentStop: history must be an array');
  const index = lastDeliverStoppedIndex(history);
  if (index === -1) return null;
  const supersededByPr = history.slice(index + 1).some(isDeliveryMarker);
  return supersededByPr ? null : history[index].data;
}

/**
 * Pure fold → the latest stop's `data` only while it is still DORMANT: its
 * class is `needs-decision` AND no `deliver-started` follows it (a later run
 * has not already picked it up). Else null. A `failed` stop is never dormant —
 * it needs a fix, not a decision. Throws on a non-array history.
 *
 * @param {Event[]} history - in-memory event array (no I/O performed)
 * @returns {(Object|null)} the dormant stop's data, or null
 */
export function dormantStop(history) {
  if (!Array.isArray(history)) throw new Error('dormantStop: history must be an array');
  const index = lastDeliverStoppedIndex(history);
  if (index === -1) return null;
  const stop = history[index].data;
  if (!stop || stop.class !== NEEDS_DECISION_CLASS) return null;
  return lastDeliverStartedIndex(history) > index ? null : stop;
}
