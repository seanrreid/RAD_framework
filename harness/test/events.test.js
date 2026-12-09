import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  reduce,
  phaseOf,
  resumeFrom,
  totalUsage,
  outcomeCounts,
  failReasonCounts,
  retryCounts,
  hookVetoCounts,
  blockedReasonCounts,
  fileFailureCounts,
  FILE_FAILURE_MIN_FEATURES,
  waveReliability,
  attemptOutcomeCounts,
  cacheUsage,
  findOrphanAttempts,
  priorAttemptState,
  deliverCompleted,
  latestStop,
  currentStop,
  dormantStop,
  modelTierSpend,
  modelTierAdvisories,
  providerSpend,
  UPGRADE_RETRY_RATE,
  DEFICITS,
  fileDeficitSignals,
  forecastForPaths,
  DELIVERY_MARKER_TYPES,
  isDeliveryMarker,
} from '../events.js';

test('reduce on empty history → null phase, no markers, no approvals', () => {
  const out = reduce([]);
  assert.equal(out.phase, null);
  assert.deepEqual(out.markers, []);
  assert.deepEqual(out.approvals, []);
});

test('reduce derives the highest-ranked phase regardless of event order', () => {
  // 'done' is terminal/highest; it should dominate even appearing before others.
  const history = [
    { feature: 'f', type: 'done', actor: 'harness', ts: '2026-01-03T00:00:00Z' },
    { feature: 'f', type: 'plan-created', actor: 'dev', ts: '2026-01-01T00:00:00Z' },
    { feature: 'f', type: 'approved', actor: 'architect', ts: '2026-01-02T00:00:00Z' },
  ];
  assert.equal(reduce(history).phase, 'done');
});

test('reduce in-progress while waves run', () => {
  const history = [
    { feature: 'f', type: 'plan-created', actor: 'dev', ts: 't1' },
    { feature: 'f', type: 'approved', actor: 'architect', ts: 't2' },
    { feature: 'f', type: 'deliver-started', actor: 'harness', ts: 't3' },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't4' },
  ];
  assert.equal(reduce(history).phase, 'in-progress');
});

test('reduce surfaces a marker per observed event type', () => {
  const history = [
    { feature: 'f', type: 'plan-created', actor: 'dev', ts: 't1' },
    { feature: 'f', type: 'approved', actor: 'architect', ts: 't2' },
    { feature: 'f', type: 'approved', actor: 'architect', ts: 't3' }, // dup type collapses
  ];
  const markers = reduce(history).markers;
  assert.ok(markers.includes('plan-created'));
  assert.ok(markers.includes('approved'));
  // markers is a set projection → 'approved' appears once.
  assert.equal(markers.filter((m) => m === 'approved').length, 1);
});

test('reduce collects every approval (direct + proxy) with audit fields', () => {
  const history = [
    { feature: 'f', type: 'approved', actor: 'architect', role: 'architect', ts: 't1' },
    {
      feature: 'f',
      type: 'approved',
      actor: 'architect',
      role: 'architect',
      recordedBy: 'dev',
      ts: 't2',
    },
  ];
  const { approvals } = reduce(history);
  assert.equal(approvals.length, 2);
  // Direct approval: role present, no recordedBy key at all (not an undefined-valued one).
  assert.deepEqual(approvals[0], { actor: 'architect', role: 'architect', ts: 't1' });
  assert.equal('recordedBy' in approvals[0], false);
  // Proxy approval: actor (identity), role (authority), recordedBy (runner) all present.
  assert.deepEqual(approvals[1], {
    actor: 'architect',
    role: 'architect',
    recordedBy: 'dev',
    ts: 't2',
  });
});

test('reduce surfaces role on approved events; actor is the identity token', () => {
  const history = [
    {
      feature: 'f',
      type: 'approved',
      actor: 'sean@torchcodelab.com',
      role: 'architect',
      ts: 't1',
    },
  ];
  const { approvals } = reduce(history);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].actor, 'sean@torchcodelab.com');
  assert.equal(approvals[0].role, 'architect');
  assert.equal('recordedBy' in approvals[0], false);
});

test('reduce ignores unknown event types for phase but still marks them', () => {
  const history = [
    { feature: 'f', type: 'plan-created', actor: 'dev', ts: 't1' },
    { feature: 'f', type: 'custom-note', actor: 'dev', ts: 't2' },
  ];
  const out = reduce(history);
  assert.equal(out.phase, 'planned'); // custom-note implies no phase
  assert.ok(out.markers.includes('custom-note'));
});

test('reduce throws on a non-array history', () => {
  assert.throws(() => reduce(null), TypeError);
  assert.throws(() => reduce({}), TypeError);
});

// ── Insights read helpers ────────────────────────────────────────────────────
// Synthetic histories below are shaped exactly per the spine record sites:
//   wave-attempt   → data.{ wave, outcome, usage } (+ source/point/hook when hook-vetoed)
//   wave-failed    → data.{ wave, reason } (matrix terminal: data.{ wave, action }, no reason)
//   wave-complete  → data.{ wave }
//   hook-veto      → data.{ point, hook, outcome, source }

test('outcomeCounts counts each (feature, wave) pair by its LAST wave-attempt outcome; ignores wave-complete', () => {
  const history = [
    // f/1: fail-tests then success → one pair, terminal 'success'.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't1', data: { wave: 1, outcome: 'fail-tests' } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't2', data: { wave: 1, outcome: 'success' } },
    // f/2: success then fail-timeout (resumed run) → terminal 'fail-timeout'.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't3', data: { wave: 2, outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't4', data: { wave: 2, outcome: 'fail-timeout' } },
    // f/3: last attempt carries no outcome → unknown (not the earlier success).
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't5', data: { wave: 3, outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't6', data: { wave: 3 } },
    // f/4: out-of-vocabulary outcome → unknown, never a new key.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't7', data: { wave: 4, outcome: 'bogus' } },
    // g/1: same wave number, different feature → its own pair.
    { feature: 'g', type: 'wave-attempt', actor: 'harness', ts: 't8', data: { wave: 1, outcome: 'abort-user' } },
    // wave-complete is ignored even when it carries an outcome.
    { feature: 'f', type: 'wave-complete', actor: 'harness', ts: 't9', data: { wave: 5, outcome: 'success' } },
    // Unplaceable attempts (no feature / non-numeric wave) contribute nothing.
    { type: 'wave-attempt', actor: 'harness', ts: 't10', data: { wave: 6, outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't11', data: { wave: '7', outcome: 'success' } },
  ];
  // Pairs: f/1 success, f/2 fail-timeout, f/3 unknown, f/4 unknown, g/1 abort-user
  //   → success 1, fail-timeout 1, abort-user 1, unknown 2, total 5 (= pair count).
  const counts = outcomeCounts(history);
  assert.equal(counts.success, 1);
  assert.equal(counts['fail-timeout'], 1);
  assert.equal(counts['abort-user'], 1);
  assert.equal(counts.unknown, 2);
  assert.equal(counts.total, 5);
  assert.equal(counts['fail-tests'], 0);
  assert.equal('bogus' in counts, false);
});

test('failReasonCounts keys wave-failed events by free-form reason', () => {
  const history = [
    { feature: 'f', type: 'wave-failed', actor: 'harness', ts: 't1', data: { wave: 1, reason: 'token-budget', spent: 9, budget: 8 } },
    { feature: 'f', type: 'wave-failed', actor: 'harness', ts: 't2', data: { wave: 2, reason: 'doom-loop' } },
    { feature: 'f', type: 'wave-failed', actor: 'harness', ts: 't3', data: { wave: 2, reason: 'doom-loop' } },
    // Matrix terminal shape: { wave, action }, no reason → 'unknown' bucket.
    { feature: 'f', type: 'wave-failed', actor: 'harness', ts: 't4', data: { wave: 3, action: 'abort' } },
    // Non-wave-failed events contribute nothing.
    { feature: 'f', type: 'wave-complete', actor: 'harness', ts: 't5', data: { wave: 1 } },
  ];
  const counts = failReasonCounts(history);
  assert.equal(counts.total, 4);
  assert.deepEqual(counts.reasons, { 'token-budget': 1, 'doom-loop': 2, unknown: 1 });
});

test('retryCounts tallies attempts per wave and counts retried waves', () => {
  const history = [
    // Wave 1: three attempts (retried).
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't1', data: { wave: 1, outcome: 'fail-tests', usage: { input: 1, output: 1, total: 2 } } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't2', data: { wave: 1, outcome: 'fail-tests' } },
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't3', data: { wave: 1, outcome: 'success' } },
    // Wave 2: single attempt (not retried).
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't4', data: { wave: 2, outcome: 'success' } },
    // Legacy attempt with no data: counts toward total, no per-wave key.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't5' },
  ];
  const counts = retryCounts(history);
  assert.equal(counts.total, 5);
  assert.deepEqual(counts.perWave, { 1: 3, 2: 1 });
  assert.equal(counts.retriedWaves, 1);
});

test('hookVetoCounts counts hook-veto events and provenance-tagged attempts separately', () => {
  const history = [
    // Spine-shaped hook-veto (pre-wave provenance record).
    { feature: 'f', type: 'hook-veto', actor: 'harness', ts: 't1', data: { point: 'pre-wave', hook: '10-policy.sh', outcome: 'abort-user', source: 'hook' } },
    // Post-wave veto: the attempt carries source/point/hook provenance.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't2', data: { wave: 1, outcome: 'abort-user', usage: { input: 1, output: 1, total: 2 }, source: 'hook', point: 'post-wave', hook: '20-scope.sh' } },
    // Untagged attempt contributes nothing.
    { feature: 'f', type: 'wave-attempt', actor: 'harness', ts: 't3', data: { wave: 2, outcome: 'success' } },
  ];
  const counts = hookVetoCounts(history);
  assert.equal(counts.vetoes, 1);
  assert.equal(counts.vetoedAttempts, 1);
});

const ZERO_FILE_FAILURES = { files: {}, belowFloor: 0, minFeatures: 2 };
const ZERO_BLOCKED = { blocked_code: 0, blocked_spec: 0, blocked_intent: 0, enrichedAttempts: 0 };

test('insights helpers return zeroed shapes on empty, non-array, and wave-event-free histories', () => {
  const approvedOnly = [
    { feature: 'f', type: 'approved', actor: 'architect', role: 'architect', ts: 't1' },
  ];
  const zeroOutcomes = {
    success: 0,
    'fail-tests': 0,
    'fail-scope': 0,
    'fail-protocol': 0,
    'fail-timeout': 0,
    'no-changes': 0,
    'abort-user': 0,
    unknown: 0,
    total: 0,
  };
  for (const history of [[], null, {}, approvedOnly]) {
    assert.deepEqual(outcomeCounts(history), zeroOutcomes);
    assert.deepEqual(failReasonCounts(history), { total: 0, reasons: {} });
    assert.deepEqual(retryCounts(history), { total: 0, retriedWaves: 0, perWave: {} });
    assert.deepEqual(hookVetoCounts(history), { vetoes: 0, vetoedAttempts: 0 });
    assert.deepEqual(blockedReasonCounts(history), ZERO_BLOCKED);
    assert.deepEqual(fileFailureCounts(history, { t: ['a.js'] }), ZERO_FILE_FAILURES);
    assert.deepEqual(attemptOutcomeCounts(history), { counts: zeroOutcomes, features: {} });
  }
});

// ── Fold parity on historical logs (AC#5) ────────────────────────────────────
// `tasks` and `verify` are OPTIONAL, data-only keys on a `wave-attempt` event's
// `data`. This block is the GATE on the "additive at parity" claim: every fold
// this module exports must return the SAME result on a log that predates those
// keys — the expected values below are hand-computed against the pre-change
// behavior, not captured from a run. Every fold is named explicitly; a partial
// sweep would not gate the claim.

/** Recursively freeze so a fold that mutated its input would throw, not pass. */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

// A realistic pre-change feature log: research → plan → approve → three waves
// (clean advance, retried advance, hook-vetoed failure) → PR. No `tasks`, no
// `verify`, anywhere.
const LEGACY_HISTORY = deepFreeze([
  { feature: 'legacy', type: 'research-created', actor: 'dev', ts: 't0' },
  { feature: 'legacy', type: 'plan-created', actor: 'dev', ts: 't1' },
  { feature: 'legacy', type: 'approved', actor: 'architect', role: 'architect', ts: 't2', data: { fingerprint: 'abc123' } },
  { feature: 'legacy', type: 'deliver-started', actor: 'harness', ts: 't3' },
  // Wave 1 — single attempt, advanced. wave-complete carries only { wave }.
  { feature: 'legacy', type: 'wave-attempt', actor: 'harness', ts: 't4', data: { wave: 1, outcome: 'success', usage: { input: 10, output: 5, total: 15 } } },
  { feature: 'legacy', type: 'wave-complete', actor: 'harness', ts: 't5', data: { wave: 1 } },
  // Wave 2 — retried; the second attempt carries no usage (command adapter).
  { feature: 'legacy', type: 'wave-attempt', actor: 'harness', ts: 't6', data: { wave: 2, outcome: 'fail-tests', usage: { input: 4, output: 2, total: 6 } } },
  { feature: 'legacy', type: 'wave-attempt', actor: 'harness', ts: 't7', data: { wave: 2, outcome: 'success' } },
  { feature: 'legacy', type: 'wave-complete', actor: 'harness', ts: 't8', data: { wave: 2, outcome: 'success' } },
  // Wave 3 — post-wave hook veto, then a reasoned terminal. Never completes.
  { feature: 'legacy', type: 'hook-veto', actor: 'harness', ts: 't9', data: { point: 'post-wave', hook: '20-scope.sh', outcome: 'abort-user', source: 'hook' } },
  { feature: 'legacy', type: 'wave-attempt', actor: 'harness', ts: 't10', data: { wave: 3, outcome: 'abort-user', usage: { input: 1, output: 1, total: 2 }, source: 'hook', point: 'post-wave', hook: '20-scope.sh' } },
  { feature: 'legacy', type: 'wave-failed', actor: 'harness', ts: 't11', data: { wave: 3, reason: 'abort-user' } },
  { feature: 'legacy', type: 'pr-opened', actor: 'harness', ts: 't12' },
]);

/** Hand-computed pre-change results — the parity baseline, asserted twice below. */
const EXPECTED = {
  reduce: {
    phase: 'delivered',
    markers: ['research-created', 'plan-created', 'approved', 'deliver-started', 'wave-attempt', 'wave-complete', 'hook-veto', 'wave-failed', 'pr-opened'],
    approvals: [{ actor: 'architect', ts: 't2', role: 'architect' }],
  },
  resumeFrom: new Set([1, 2]),
  totalUsage: { input: 15, output: 8, total: 23 },
  // outcomeCounts counts each (feature, wave) pair's LAST wave-attempt outcome
  // (#122 — wave-complete carries no outcome on a real spine log, so the fold
  // now ignores it). Pairs: legacy/1 last=success; legacy/2 fail-tests→success,
  // last=success; legacy/3 last=abort-user → success 2, abort-user 1, total 3.
  // tasks/verify are still never read, so the parity claim itself is unchanged.
  outcomeCounts: {
    success: 2,
    'fail-tests': 0,
    'fail-scope': 0,
    'fail-protocol': 0,
    'fail-timeout': 0,
    'no-changes': 0,
    'abort-user': 1,
    unknown: 0,
    total: 3,
  },
  failReasonCounts: { total: 1, reasons: { 'abort-user': 1 } },
  retryCounts: { total: 4, retriedWaves: 1, perWave: { 1: 1, 2: 2, 3: 1 } },
};

/** Assert all six folds against the parity baseline. Named one by one on purpose. */
function assertFoldParity(history, label) {
  assert.deepEqual(reduce(history), EXPECTED.reduce, `reduce ${label}`);
  assert.deepEqual(resumeFrom(history), EXPECTED.resumeFrom, `resumeFrom ${label}`);
  assert.deepEqual(totalUsage(history), EXPECTED.totalUsage, `totalUsage ${label}`);
  assert.deepEqual(outcomeCounts(history), EXPECTED.outcomeCounts, `outcomeCounts ${label}`);
  assert.deepEqual(failReasonCounts(history), EXPECTED.failReasonCounts, `failReasonCounts ${label}`);
  assert.deepEqual(retryCounts(history), EXPECTED.retryCounts, `retryCounts ${label}`);
}

test('AC#5 — all six folds match pre-change values on a log lacking tasks/verify', () => {
  // Guard the fixture itself: if either new key ever leaks into the "historical"
  // log the parity claim would be vacuous, so assert their total absence first.
  const serialized = JSON.stringify(LEGACY_HISTORY);
  assert.equal(serialized.includes('"tasks"'), false);
  assert.equal(serialized.includes('"verify"'), false);

  assertFoldParity(LEGACY_HISTORY, 'on the legacy history');
});

test('AC#5 — the same folds are unmoved when tasks/verify ARE present (additive)', () => {
  // Same log, with both optional keys attached to every wave-attempt. No fold
  // reads them, so every result must be identical to the legacy baseline.
  const augmented = deepFreeze(
    LEGACY_HISTORY.map((event) =>
      event.type === 'wave-attempt'
        ? {
            ...event,
            data: {
              ...event.data,
              tasks: [{ title: 'a task', status: 'complete' }],
              verify: { command: 'npm test', status: 0, passed: true },
            },
          }
        : event,
    ),
  );
  assertFoldParity(augmented, 'on the augmented history');
});

test('phaseOf is pure — no filesystem access (only the passed array matters)', () => {
  // Pure-fold contract: the result is a function solely of its argument. We assert
  // determinism + absence of any I/O by confirming repeated calls with a frozen
  // input are identical and that no event with a bogus path is consulted.
  const history = Object.freeze([
    Object.freeze({ feature: 'f', type: 'pr-opened', actor: 'harness', ts: 't1' }),
  ]);
  assert.equal(phaseOf(history), 'delivered');
  assert.equal(phaseOf(history), 'delivered');
  // A second, independent call with empty input is unaffected by the first.
  assert.equal(phaseOf([]), null);
});

// ── Regression fence over the five insights folds on the fixture corpus ──────
// harness/test/fixtures/insights is laid out as a RAD_STATE_DIR: one
// <feature>/events.jsonl per feature (legacy = pre-#89 no `tasks`; enriched =
// `tasks` on every attempt; mixed = both shapes interleaved). The expected
// objects below are HAND-COMPUTED from the fixture lines — never recomputed
// from the folds under test — so any later change that moves an existing fold's
// output on these logs turns this test red. (outcomeCounts' literals moved ONCE,
// deliberately, in #122: it now counts terminal wave-attempt outcomes per
// (feature, wave) pair instead of outcome-less wave-complete events.)
const INSIGHTS_FIXTURE_DIR = fileURLToPath(new URL('./fixtures/insights/', import.meta.url));
const INSIGHTS_FIXTURE_FEATURES = ['legacy', 'enriched', 'mixed'];

/** Parse one fixture feature's events.jsonl (one event per non-empty line). */
function loadInsightsFixture(feature) {
  return readFileSync(join(INSIGHTS_FIXTURE_DIR, feature, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Outcome-count shape with every bucket zeroed, overridden per fixture. */
function outcomesWith(overrides) {
  return {
    success: 0,
    'fail-tests': 0,
    'fail-scope': 0,
    'fail-protocol': 0,
    'fail-timeout': 0,
    'no-changes': 0,
    'abort-user': 0,
    unknown: 0,
    total: 0,
    ...overrides,
  };
}

const FENCE_EXPECTED = {
  legacy: {
    // Usage: 140 + (80+20, no explicit total) = 240; the 2nd wave-2 and wave-3 attempts carry none.
    totalUsage: { input: 180, output: 60, total: 240 },
    // Terminal attempt per (feature, wave) pair (lines 5, 7-8, 10):
    //   w1 success; w2 fail-tests→success = success; w3 fail-timeout
    //   → success 2, fail-timeout 1, total 3 pairs.
    outcomeCounts: outcomesWith({ success: 2, 'fail-timeout': 1, total: 3 }),
    // The wave-3 surface terminal records { wave, action } with no reason.
    failReasonCounts: { total: 1, reasons: { unknown: 1 } },
    retryCounts: { total: 4, retriedWaves: 1, perWave: { 1: 1, 2: 2, 3: 1 } },
    hookVetoCounts: { vetoes: 0, vetoedAttempts: 0 },
  },
  enriched: {
    // Usage: 250 + 150 + 75 + 50; the resumed wave-2 attempt carries none.
    totalUsage: { input: 420, output: 105, total: 525 },
    // Terminal attempt per pair (lines 4, 6-7-10, 13):
    //   w1 success; w2 fail-tests→fail-scope→success = success; w3 abort-user
    //   → success 2, abort-user 1, total 3 pairs.
    outcomeCounts: outcomesWith({ success: 2, 'abort-user': 1, total: 3 }),
    failReasonCounts: { total: 2, reasons: { 'budget-exhausted': 1, 'abort-user': 1 } },
    retryCounts: { total: 5, retriedWaves: 1, perWave: { 1: 1, 2: 3, 3: 1 } },
    // One post-wave veto: a hook-veto event AND a provenance-tagged attempt.
    hookVetoCounts: { vetoes: 1, vetoedAttempts: 1 },
  },
  mixed: {
    // Usage: 60 + 90 + (30+5, no explicit total) + (total-only 40) = 225.
    totalUsage: { input: 150, output: 35, total: 225 },
    // Terminal attempt per pair (lines 4-5, 7, 9-10):
    //   w1 fail-protocol→success = success; w2 no-changes; w3 fail-tests→fail-tests
    //   → success 1, no-changes 1, fail-tests 1, total 3 pairs.
    outcomeCounts: outcomesWith({ success: 1, 'no-changes': 1, 'fail-tests': 1, total: 3 }),
    // doom-loop terminal, then a pre-wave-veto abort with { wave, action } only.
    failReasonCounts: { total: 2, reasons: { 'doom-loop': 1, unknown: 1 } },
    retryCounts: { total: 5, retriedWaves: 2, perWave: { 1: 2, 2: 1, 3: 2 } },
    // Pre-wave veto: a hook-veto event with no tagged attempt.
    hookVetoCounts: { vetoes: 1, vetoedAttempts: 0 },
  },
};

test('regression fence — the five insights folds return committed literals on every fixture', () => {
  for (const feature of INSIGHTS_FIXTURE_FEATURES) {
    const history = deepFreeze(loadInsightsFixture(feature));
    assert.ok(history.length > 0, `${feature} fixture is non-empty`);
    for (const event of history) assert.equal(event.feature, feature, `${feature} fixture feature field`);
    const expected = FENCE_EXPECTED[feature];
    assert.deepStrictEqual(totalUsage(history), expected.totalUsage, `totalUsage on ${feature}`);
    assert.deepStrictEqual(outcomeCounts(history), expected.outcomeCounts, `outcomeCounts on ${feature}`);
    assert.deepStrictEqual(failReasonCounts(history), expected.failReasonCounts, `failReasonCounts on ${feature}`);
    assert.deepStrictEqual(retryCounts(history), expected.retryCounts, `retryCounts on ${feature}`);
    assert.deepStrictEqual(hookVetoCounts(history), expected.hookVetoCounts, `hookVetoCounts on ${feature}`);
  }
});

test('regression fence — the fixture corpus covers legacy, enriched, and mixed task shapes', () => {
  const attempts = (feature) => loadInsightsFixture(feature).filter((e) => e.type === 'wave-attempt');
  assert.equal(attempts('legacy').some((e) => 'tasks' in e.data), false, 'legacy has no tasks key');
  assert.equal(attempts('enriched').every((e) => Array.isArray(e.data.tasks)), true, 'enriched always has tasks');
  const mixed = attempts('mixed');
  assert.equal(mixed.some((e) => Array.isArray(e.data.tasks)), true, 'mixed has enriched attempts');
  assert.equal(mixed.some((e) => !('tasks' in e.data)), true, 'mixed has legacy attempts');
  const statuses = new Set(
    INSIGHTS_FIXTURE_FEATURES.flatMap((f) => attempts(f).flatMap((e) => (e.data.tasks || []).map((t) => t.status))),
  );
  for (const status of ['complete', 'done_with_concerns', 'blocked_code', 'blocked_spec', 'blocked_intent']) {
    assert.ok(statuses.has(status), `corpus carries a ${status} task`);
  }
});

// ── blockedReasonCounts (Wave 2, AC#3) ───────────────────────────────────────
// Expected values are HAND-COMPUTED from the fixture lines:
//   legacy   — no attempt carries `tasks` → zeroed, enrichedAttempts 0.
//   enriched — 5 attempts, all with tasks; blocked tasks: one blocked_code
//              (wave 2 try 1), one blocked_spec (wave 2 try 2), one
//              blocked_intent (wave 3); complete/done_with_concerns ignored.
//   mixed    — 5 attempts, 2 with tasks (wave 1 try 2: two completes; wave 3
//              try 1: one blocked_code); the 3 legacy attempts contribute nothing.
const BLOCKED_EXPECTED = {
  legacy: ZERO_BLOCKED,
  enriched: { blocked_code: 1, blocked_spec: 1, blocked_intent: 1, enrichedAttempts: 5 },
  mixed: { blocked_code: 1, blocked_spec: 0, blocked_intent: 0, enrichedAttempts: 2 },
};

test('blockedReasonCounts buckets per-task blocked statuses on every fixture', () => {
  for (const feature of INSIGHTS_FIXTURE_FEATURES) {
    const history = deepFreeze(loadInsightsFixture(feature));
    assert.deepStrictEqual(blockedReasonCounts(history), BLOCKED_EXPECTED[feature], `blockedReasonCounts on ${feature}`);
  }
});

test('blockedReasonCounts is zeroed on tasks-free attempts and ignores malformed task data', () => {
  const tasksFree = [{ type: 'wave-attempt', data: { wave: 1, outcome: 'success' } }, { type: 'wave-attempt' }];
  assert.deepStrictEqual(blockedReasonCounts(tasksFree), ZERO_BLOCKED);
  const malformed = deepFreeze([
    { type: 'wave-attempt', data: { wave: 1, tasks: [] } },
    { type: 'wave-attempt', data: { wave: 1, tasks: 'blocked_code' } },
    { type: 'wave-attempt', data: { wave: 2, tasks: [null, { status: 7 }, { status: 'blocked_other' }, { title: 'x' }] } },
    { type: 'wave-complete', data: { wave: 2, tasks: [{ status: 'blocked_code' }] } },
    null,
  ]);
  // Only the wave-2 attempt carries a non-empty tasks array; none of its entries is a known blocked status.
  assert.deepStrictEqual(blockedReasonCounts(malformed), { ...ZERO_BLOCKED, enrichedAttempts: 1 });
});

// ── fileFailureCounts (Wave 3, AC#4) ─────────────────────────────────────────
// Synthetic title -> File: mapping over the fixture corpus. Blocked tasks in the
// corpus (HAND-COUNTED from the fixture lines):
//   enriched — "Add blocked-task fold" blocked_code + blocked_spec (wave 2, two
//              tries); "Update rad-insights Step 4c" blocked_intent (wave 3).
//   mixed    — "Add blocked-task fold" blocked_code (wave 3 try 1).
//   legacy   — no `tasks` anywhere → contributes nothing.
// So: events.js = 3 (blocked-task fold) + 1 (Step 4c) = 4 over {enriched, mixed};
// events.test.js = 3 over {enriched, mixed}; rad-insights.md = 1 over {enriched}
// only → below the default floor of 2. "Add fixture corpus" never blocks.
const SYNTHETIC_TASK_FILES = {
  'Add blocked-task fold': ['harness/events.js', 'harness/test/events.test.js'],
  'Update rad-insights Step 4c': ['.claude/commands/shared/rad-insights.md', 'harness/events.js'],
  'Add fixture corpus': ['harness/test/fixtures/insights/legacy/events.jsonl'],
};

function loadAllInsightsFixtures() {
  return INSIGHTS_FIXTURE_FEATURES.flatMap((feature) => loadInsightsFixture(feature));
}

test('fileFailureCounts reports files failing in >= floor features with literal counts', () => {
  const history = deepFreeze(loadAllInsightsFixtures());
  assert.equal(FILE_FAILURE_MIN_FEATURES, 2);
  assert.deepStrictEqual(fileFailureCounts(history, deepFreeze({ ...SYNTHETIC_TASK_FILES })), {
    files: {
      'harness/events.js': { failures: 4, features: ['enriched', 'mixed'] },
      'harness/test/events.test.js': { failures: 3, features: ['enriched', 'mixed'] },
    },
    belowFloor: 1,
    minFeatures: 2,
  });
});

test('fileFailureCounts keeps a single-feature file below the floor', () => {
  const enrichedOnly = deepFreeze(loadInsightsFixture('enriched'));
  assert.deepStrictEqual(fileFailureCounts(enrichedOnly, SYNTHETIC_TASK_FILES), {
    files: {},
    belowFloor: 3,
    minFeatures: 2,
  });
  // An explicit floor of 1 surfaces every attributed file; the floor is echoed.
  const floorOne = fileFailureCounts(enrichedOnly, SYNTHETIC_TASK_FILES, 1);
  assert.equal(floorOne.minFeatures, 1);
  assert.deepStrictEqual(floorOne.files['.claude/commands/shared/rad-insights.md'], { failures: 1, features: ['enriched'] });
  // A malformed floor falls back to the named default rather than disabling it.
  for (const bad of [0, -1, 1.5, '3', null]) {
    assert.equal(fileFailureCounts([], {}, bad).minFeatures, FILE_FAILURE_MIN_FEATURES);
  }
});

test('fileFailureCounts is zeroed on missing/non-object taskFiles and unattributable attempts', () => {
  const history = deepFreeze(loadAllInsightsFixtures());
  for (const taskFiles of [undefined, null, 'x', 7, ['harness/events.js'], {}]) {
    assert.deepStrictEqual(fileFailureCounts(history, taskFiles), ZERO_FILE_FAILURES);
  }
  const unattributable = deepFreeze([
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } },
    { type: 'wave-attempt', data: { tasks: [{ title: 't', status: 'blocked_code' }] } },
    { feature: 'b', type: 'wave-attempt', data: { tasks: [{ title: 'other', status: 'blocked_code' }] } },
    { feature: 'c', type: 'wave-attempt', data: { tasks: [{ title: 't', status: 'complete' }, null, { status: 'blocked_code' }] } },
    { feature: 'd', type: 'wave-complete', data: { tasks: [{ title: 't', status: 'blocked_code' }] } },
    { feature: 'e', type: 'wave-attempt', data: { tasks: [{ title: 'constructor', status: 'blocked_code' }] } },
    null,
  ]);
  assert.deepStrictEqual(fileFailureCounts(unattributable, { t: ['a.js'] }), ZERO_FILE_FAILURES);
});

test('fileFailureCounts is pure — frozen inputs, no filesystem, only the mapping is consulted', () => {
  const history = deepFreeze(loadAllInsightsFixtures());
  const consulted = new Set();
  const mapping = new Proxy(deepFreeze({ ...SYNTHETIC_TASK_FILES }), {
    get(target, key) {
      consulted.add(key);
      return target[key];
    },
  });
  const first = fileFailureCounts(history, mapping);
  assert.deepStrictEqual(fileFailureCounts(history, mapping), first);
  // Only blocked task titles are looked up; the never-blocked title is not.
  assert.deepStrictEqual([...consulted].sort(), ['Add blocked-task fold', 'Update rad-insights Step 4c']);
  // The fold and its helpers name no filesystem API (events.js imports only hook-runner.js).
  const source = readFileSync(fileURLToPath(new URL('../events.js', import.meta.url)), 'utf8');
  const foldSource = source.slice(source.indexOf('export const FILE_FAILURE_MIN_FEATURES'));
  assert.doesNotMatch(foldSource, /\bfs\b|readFile|readdir|require\(|import /);
});

// ── waveReliability (Wave 4, AC#5) ───────────────────────────────────────────
// Expected values are HAND-COMPUTED from the fixture lines. Each (feature, wave)
// pair's attempts span every deliver run of that feature:
//   legacy   — w1: [success]; w2: [fail-tests, success]; w3: [fail-timeout]
//   enriched — w1: [success]; w2: [fail-tests, fail-scope, success] (two runs);
//              w3: [abort-user] (hook-vetoed attempt, still an attempt)
//   mixed    — w1: [fail-protocol, success]; w2: [no-changes]; w3: [fail-tests, fail-tests]
const ZERO_RELIABILITY = { perPosition: {}, features: 0 };
const slot = (attempts, firstAttemptSuccess, retried, samples) => ({ attempts, firstAttemptSuccess, retried, samples });
const RELIABILITY_PER_FEATURE = {
  legacy: { perPosition: { 1: slot(1, 1, 0, 1), 2: slot(2, 0, 1, 1), 3: slot(1, 0, 0, 1) }, features: 1 },
  enriched: { perPosition: { 1: slot(1, 1, 0, 1), 2: slot(3, 0, 1, 1), 3: slot(1, 0, 0, 1) }, features: 1 },
  mixed: { perPosition: { 1: slot(2, 0, 1, 1), 2: slot(1, 0, 0, 1), 3: slot(2, 0, 1, 1) }, features: 1 },
};

test('waveReliability returns literal per-position counts across the fixture corpus', () => {
  const history = deepFreeze(loadAllInsightsFixtures());
  assert.deepStrictEqual(waveReliability(history), {
    perPosition: { 1: slot(4, 2, 1, 3), 2: slot(6, 0, 2, 3), 3: slot(4, 0, 1, 3) },
    features: 3,
  });
});

test('waveReliability reports a single-feature history at its true n (no floor in the fold)', () => {
  for (const feature of INSIGHTS_FIXTURE_FEATURES) {
    const history = deepFreeze(loadInsightsFixture(feature));
    assert.deepStrictEqual(waveReliability(history), RELIABILITY_PER_FEATURE[feature], feature);
  }
});

test('waveReliability never reads usage — throwing usage getters and a guarding Proxy change nothing', () => {
  const expected = waveReliability(deepFreeze(loadAllInsightsFixtures()));
  const withThrowingGetters = loadAllInsightsFixtures().map((event) => {
    if (!event.data) return event;
    const data = { ...event.data };
    delete data.usage;
    Object.defineProperty(data, 'usage', {
      enumerable: true,
      get() {
        throw new Error('waveReliability must not read usage');
      },
    });
    return { ...event, data };
  });
  assert.deepStrictEqual(waveReliability(withThrowingGetters), expected);
  const read = new Set();
  const proxied = loadAllInsightsFixtures().map((event) =>
    event.data
      ? {
          ...event,
          data: new Proxy(event.data, {
            get(target, key) {
              read.add(key);
              if (key === 'usage') throw new Error('waveReliability must not read usage');
              return target[key];
            },
          }),
        }
      : event,
  );
  assert.deepStrictEqual(waveReliability(proxied), expected);
  assert.ok(!read.has('usage'));
  assert.deepStrictEqual([...read].sort(), ['outcome', 'wave']);
});

test('waveReliability is zeroed on empty / null / non-array / wave-attempt-free input', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(waveReliability(input), ZERO_RELIABILITY);
  }
  const waveFree = deepFreeze([
    { feature: 'a', type: 'plan-created' },
    { feature: 'a', type: 'wave-complete', data: { wave: 1, outcome: 'success' } },
    { feature: 'a', type: 'wave-failed', data: { wave: 2, reason: 'doom-loop' } },
  ]);
  assert.deepStrictEqual(waveReliability(waveFree), ZERO_RELIABILITY);
  const unplaceable = deepFreeze([
    null,
    { type: 'wave-attempt', data: { wave: 1, outcome: 'success' } },
    { feature: '', type: 'wave-attempt', data: { wave: 1, outcome: 'success' } },
    { feature: 'a', type: 'wave-attempt' },
    { feature: 'a', type: 'wave-attempt', data: { outcome: 'success' } },
    { feature: 'a', type: 'wave-attempt', data: { wave: '1', outcome: 'success' } },
    { feature: 'a', type: 'wave-attempt', data: { wave: Number.NaN, outcome: 'success' } },
  ]);
  assert.deepStrictEqual(waveReliability(unplaceable), ZERO_RELIABILITY);
});

test('waveReliability keys pairs by feature — same wave in two features is two samples', () => {
  const history = deepFreeze([
    { feature: 'a', type: 'wave-attempt', data: { wave: 1 } },
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, outcome: 'success' } },
    { feature: 'b', type: 'wave-attempt', data: { wave: 1, outcome: 'success' } },
  ]);
  // Feature a's first attempt has no outcome → not a first-attempt success.
  assert.deepStrictEqual(waveReliability(history), { perPosition: { 1: slot(3, 1, 1, 2) }, features: 2 });
});

// ── attemptOutcomeCounts (Wave 5 revision, AC#6) ─────────────────────────────
// The spine records outcomes ONLY on wave-attempt events; wave-complete carries
// { wave } alone. Expected values are HAND-COMPUTED from the fixture lines:
//   legacy   — success, fail-tests, success, fail-timeout
//   enriched — success, fail-tests, fail-scope, success, abort-user
//   mixed    — fail-protocol, success, no-changes, fail-tests, fail-tests
const ATTEMPT_OUTCOMES_PER_FEATURE = {
  legacy: {
    counts: outcomesWith({ success: 2, 'fail-tests': 1, 'fail-timeout': 1, total: 4 }),
    features: { success: ['legacy'], 'fail-tests': ['legacy'], 'fail-timeout': ['legacy'] },
  },
  enriched: {
    counts: outcomesWith({ success: 2, 'fail-tests': 1, 'fail-scope': 1, 'abort-user': 1, total: 5 }),
    features: {
      success: ['enriched'],
      'fail-tests': ['enriched'],
      'fail-scope': ['enriched'],
      'abort-user': ['enriched'],
    },
  },
  mixed: {
    counts: outcomesWith({ success: 1, 'fail-tests': 2, 'fail-protocol': 1, 'no-changes': 1, total: 5 }),
    features: {
      'fail-protocol': ['mixed'],
      success: ['mixed'],
      'no-changes': ['mixed'],
      'fail-tests': ['mixed'],
    },
  },
};

test('attemptOutcomeCounts returns literal counts and features on each committed fixture', () => {
  for (const feature of INSIGHTS_FIXTURE_FEATURES) {
    const history = deepFreeze(loadInsightsFixture(feature));
    assert.deepStrictEqual(attemptOutcomeCounts(history), ATTEMPT_OUTCOMES_PER_FEATURE[feature], feature);
  }
});

test('attemptOutcomeCounts aggregates distinct features per outcome across the corpus', () => {
  const out = attemptOutcomeCounts(deepFreeze(loadAllInsightsFixtures()));
  assert.deepStrictEqual(
    out.counts,
    outcomesWith({
      success: 5,
      'fail-tests': 4,
      'fail-scope': 1,
      'fail-protocol': 1,
      'fail-timeout': 1,
      'no-changes': 1,
      'abort-user': 1,
      total: 14,
    }),
  );
  assert.deepStrictEqual(out.features['fail-tests'], ['legacy', 'enriched', 'mixed']);
  assert.deepStrictEqual(out.features['fail-protocol'], ['mixed']);
});

test('attemptOutcomeCounts ignores wave-complete events — even ones carrying an outcome', () => {
  const history = deepFreeze([
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-protocol' } },
    { feature: 'a', type: 'wave-complete', data: { wave: 1 } },
    { feature: 'a', type: 'wave-complete', data: { wave: 2, outcome: 'fail-protocol' } },
    { feature: 'b', type: 'wave-failed', data: { wave: 1, reason: 'doom-loop', outcome: 'fail-scope' } },
  ]);
  assert.deepStrictEqual(attemptOutcomeCounts(history), {
    counts: outcomesWith({ 'fail-protocol': 1, total: 1 }),
    features: { 'fail-protocol': ['a'] },
  });
});

test('attemptOutcomeCounts is zeroed on empty / null / non-array / wave-attempt-free input', () => {
  const zero = { counts: outcomesWith({}), features: {} };
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(attemptOutcomeCounts(input), zero);
  }
  const attemptFree = deepFreeze([
    { feature: 'a', type: 'plan-created' },
    { feature: 'a', type: 'wave-complete', data: { wave: 1 } },
  ]);
  assert.deepStrictEqual(attemptOutcomeCounts(attemptFree), zero);
});

test('attemptOutcomeCounts buckets missing/unknown outcomes and skips feature-less attempts in features', () => {
  const history = deepFreeze([
    null,
    { feature: 'a', type: 'wave-attempt' },
    { feature: 'a', type: 'wave-attempt', data: { outcome: 'exploded' } },
    { type: 'wave-attempt', data: { outcome: 'fail-scope' } },
    { feature: '', type: 'wave-attempt', data: { outcome: 'fail-scope' } },
    { feature: 'b', type: 'wave-attempt', data: { outcome: 'fail-scope' } },
    { feature: 'b', type: 'wave-attempt', data: { outcome: 'fail-scope' } },
  ]);
  assert.deepStrictEqual(attemptOutcomeCounts(history), {
    counts: outcomesWith({ unknown: 2, 'fail-scope': 4, total: 6 }),
    features: { unknown: ['a'], 'fail-scope': ['b'] },
  });
});

test('attemptOutcomeCounts never reads usage', () => {
  const expected = attemptOutcomeCounts(deepFreeze(loadAllInsightsFixtures()));
  const guarded = loadAllInsightsFixtures().map((event) => {
    if (!event.data) return event;
    const data = { ...event.data };
    delete data.usage;
    Object.defineProperty(data, 'usage', {
      enumerable: true,
      get() {
        throw new Error('attemptOutcomeCounts must not read usage');
      },
    });
    return { ...event, data };
  });
  assert.deepStrictEqual(attemptOutcomeCounts(guarded), expected);
});

// ── cacheUsage ───────────────────────────────────────────────────────────────
// Every expected value below is hand-computed; the arithmetic is in comments.

const CACHE_ZERO = { attempts: [], totals: { cacheRead: 0, input: 0 }, withoutCache: 0 };

test('cacheUsage lists a retry whose ratio drops from positive to 0', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests', usage: { input: 200, output: 50, cacheRead: 800 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'success', usage: { input: 1000, output: 50, cacheRead: 0 } } },
  ]);
  assert.deepStrictEqual(cacheUsage(history), {
    attempts: [
      // 800 / (200 + 800) = 800 / 1000 = 0.8
      { feature: 'f', wave: 1, attempt: 1, cacheRead: 800, input: 200, ratio: 0.8 },
      // 0 / (1000 + 0) = 0
      { feature: 'f', wave: 1, attempt: 2, cacheRead: 0, input: 1000, ratio: 0 },
    ],
    // cacheRead 800 + 0 = 800; input 200 + 1000 = 1200
    totals: { cacheRead: 800, input: 1200 },
    withoutCache: 0,
  });
});

test('cacheUsage counts legacy attempts with no usage (or no cacheRead) in withoutCache', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, outcome: 'success', usage: { input: 10, output: 5 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 3, outcome: 'success', usage: null } },
  ]);
  // 3 placeable attempts, none with a cacheRead → withoutCache 3, nothing listed.
  assert.deepStrictEqual(cacheUsage(history), { ...CACHE_ZERO, withoutCache: 3 });
});

test('cacheUsage ratio is null on a zero denominator; missing input is treated as 0', () => {
  const history = deepFreeze([
    // input 0 + cacheRead 0 = 0 → null
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, usage: { input: 0, cacheRead: 0 } } },
    // input absent → 0; 0 + 0 = 0 → null
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, usage: { cacheRead: 0 } } },
    // input absent → 0; 50 / (0 + 50) = 1
    { feature: 'f', type: 'wave-attempt', data: { wave: 3, usage: { cacheRead: 50 } } },
  ]);
  assert.deepStrictEqual(cacheUsage(history), {
    attempts: [
      { feature: 'f', wave: 1, attempt: 1, cacheRead: 0, input: 0, ratio: null },
      { feature: 'f', wave: 2, attempt: 1, cacheRead: 0, input: 0, ratio: null },
      { feature: 'f', wave: 3, attempt: 1, cacheRead: 50, input: 0, ratio: 1 },
    ],
    // cacheRead 0 + 0 + 50 = 50; input 0 + 0 + 0 = 0
    totals: { cacheRead: 50, input: 0 },
    withoutCache: 0,
  });
});

test('cacheUsage on a mixed history: invalid cacheRead values count as withoutCache, ordinals span them', () => {
  const history = deepFreeze([
    { feature: 'a', type: 'wave-complete', data: { wave: 1 } }, // ignored: not an attempt
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, usage: { input: 100 } } }, // a/1 #1 no cache
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, usage: { input: 300, cacheRead: 100 } } }, // a/1 #2
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, usage: { input: 5, cacheRead: -1 } } }, // a/1 #3 negative
    { feature: 'a', type: 'wave-attempt', data: { wave: 2, usage: { input: 5, cacheRead: Infinity } } }, // a/2 #1 non-finite
    { feature: 'a', type: 'wave-attempt', data: { wave: 2, usage: { input: 5, cacheRead: '9' } } }, // a/2 #2 string
    { feature: 'b', type: 'wave-attempt', data: { wave: 1, usage: { input: -7, cacheRead: 30 } } }, // b/1 #1 bad input → 0
  ]);
  assert.deepStrictEqual(cacheUsage(history), {
    attempts: [
      // 100 / (300 + 100) = 100 / 400 = 0.25
      { feature: 'a', wave: 1, attempt: 2, cacheRead: 100, input: 300, ratio: 0.25 },
      // input -7 invalid → 0; 30 / (0 + 30) = 1
      { feature: 'b', wave: 1, attempt: 1, cacheRead: 30, input: 0, ratio: 1 },
    ],
    // cacheRead 100 + 30 = 130; input 300 + 0 = 300
    totals: { cacheRead: 130, input: 300 },
    // a/1 #1 (absent) + a/1 #3 (negative) + a/2 #1 (Infinity) + a/2 #2 (string) = 4
    withoutCache: 4,
  });
});

test('cacheUsage skips attempts that cannot be placed in a (feature, wave), as collectWavePairs does', () => {
  const history = deepFreeze([
    null,
    { type: 'wave-attempt', data: { wave: 1, usage: { input: 1, cacheRead: 1 } } }, // no feature
    { feature: '', type: 'wave-attempt', data: { wave: 1, usage: { input: 1, cacheRead: 1 } } }, // empty feature
    { feature: 'f', type: 'wave-attempt', data: { usage: { input: 1, cacheRead: 1 } } }, // no wave
    { feature: 'f', type: 'wave-attempt', data: { wave: 'x', usage: { input: 1 } } }, // non-numeric wave
    { feature: 'f', type: 'wave-attempt' }, // no data
  ]);
  // Every attempt is unplaceable → skipped: nothing listed, nothing in withoutCache.
  assert.deepStrictEqual(cacheUsage(history), CACHE_ZERO);
});

test('cacheUsage is zeroed on empty / null / non-array input', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(cacheUsage(input), CACHE_ZERO);
  }
});

test('cacheUsage reports no cache data on the committed fixture corpus and leaves totalUsage unchanged', () => {
  const history = deepFreeze(loadAllInsightsFixtures());
  const usageBefore = totalUsage(history);
  const out = cacheUsage(history);
  assert.deepStrictEqual(out.attempts, []);
  assert.deepStrictEqual(out.totals, { cacheRead: 0, input: 0 });
  // Fixtures carry no cacheRead → every attempt is withoutCache:
  // enriched 5 + legacy 4 + mixed 5 = 14 wave-attempt events.
  assert.equal(out.withoutCache, 14);
  assert.deepStrictEqual(totalUsage(history), usageBefore);
});

// ── #119 wave-attempt durability helpers ─────────────────────────────────────
const PRIOR_ZERO = { attempts: 0, lastPrint: null };

test('findOrphanAttempts reports a wave-started with no later matching wave-attempt', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'deliver-started', data: {} },
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 1 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'success' } },
    { feature: 'f', type: 'wave-complete', data: { wave: 1 } },
    { feature: 'f', type: 'wave-started', data: { wave: 2, attempt: 1, model: 'm' } }, // crash here
  ]);
  // wave 1 attempt 1 is matched by the attempt at index 2; wave 2 attempt 1 has nothing after it.
  assert.deepStrictEqual(findOrphanAttempts(history), [{ wave: 2, attempt: 1 }]);
});

test('findOrphanAttempts is idempotent: a converged orphan is no longer reported', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-started', data: { wave: 2, attempt: 1 } },
    // synthetic convergence appended on resume
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, attempt: 1, outcome: 'fail-timeout', reason: 'orphaned' } },
  ]);
  assert.deepStrictEqual(findOrphanAttempts(history), []);
});

test('findOrphanAttempts requires the matching attempt to come LATER, and to match the attempt ordinal', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'fail-tests' } }, // before → no match
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 1 } },
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 2 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 2, outcome: 'fail-tests' } }, // matches attempt 2 only
    { feature: 'f', type: 'wave-started', data: { wave: 3, attempt: 1 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 4, attempt: 1, outcome: 'success' } }, // other wave → no match
  ]);
  // w1a1: only matching attempt is at index 0 < 1 → orphan; w1a2 matched at index 3; w3a1: nothing for wave 3.
  assert.deepStrictEqual(findOrphanAttempts(history), [
    { wave: 1, attempt: 1 },
    { wave: 3, attempt: 1 },
  ]);
});

test('findOrphanAttempts infers legacy attempt ordinals by per-wave order', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } }, // legacy → ordinal 1
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } }, // legacy → ordinal 2
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 3 } },
  ]);
  // Legacy ordinals are 1 and 2 and both precede the start; nothing carries ordinal 3 → orphan.
  assert.deepStrictEqual(findOrphanAttempts(history), [{ wave: 1, attempt: 3 }]);

  const converged = deepFreeze([
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 1 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'success' } }, // legacy → ordinal 1
  ]);
  // Ordinal 1 inferred for the later legacy attempt → matches → no orphan.
  assert.deepStrictEqual(findOrphanAttempts(converged), []);
});

test('findOrphanAttempts skips non-numeric waves and wave-started without a positive-integer attempt', () => {
  const history = deepFreeze([
    null,
    { feature: 'f', type: 'wave-started' }, // no data
    { feature: 'f', type: 'wave-started', data: { wave: '1', attempt: 1 } }, // string wave
    { feature: 'f', type: 'wave-started', data: { wave: NaN, attempt: 1 } }, // non-finite wave
    { feature: 'f', type: 'wave-started', data: { wave: 1 } }, // no attempt
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 0 } }, // zero attempt
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: -2 } }, // negative attempt
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 1.5 } }, // non-integer attempt
  ]);
  assert.deepStrictEqual(findOrphanAttempts(history), []);
});

test('findOrphanAttempts is [] on empty / null / non-array input', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(findOrphanAttempts(input), []);
  }
});

test('priorAttemptState counts only attempts since the wave\'s last terminal wave-failed', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'fail-tests' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 2, outcome: 'fail-tests', fingerprint: 'aaa' } },
    { feature: 'f', type: 'wave-failed', data: { wave: 1, reason: 'doom-loop' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'fail-tests', fingerprint: 'bbb' } },
  ]);
  // 2 attempts, then a terminal resets to 0, then 1 more → attempts 1; last print is 'bbb'.
  assert.deepStrictEqual(priorAttemptState(history, 1), { attempts: 1, lastPrint: 'bbb' });
});

test('priorAttemptState resets on a matrix wave-failed (action) too, and is zero right after it', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, attempt: 1, outcome: 'fail-timeout', fingerprint: 'x' } },
    { feature: 'f', type: 'wave-failed', data: { wave: 2, action: 'surface' } },
  ]);
  // 1 attempt, then terminal → 0 attempts since; nothing after it → lastPrint null.
  assert.deepStrictEqual(priorAttemptState(history, 2), PRIOR_ZERO);
});

test('priorAttemptState seeds lastPrint from the last attempt\'s fingerprint', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 1 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'fail-tests', fingerprint: 'p1' } },
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 2 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 2, outcome: 'fail-tests', fingerprint: 'p2' } },
  ]);
  // 2 attempts (wave-started is not an attempt); the last carries 'p2'.
  assert.deepStrictEqual(priorAttemptState(history, 1), { attempts: 2, lastPrint: 'p2' });
});

test('priorAttemptState gives lastPrint null for legacy / empty / non-string fingerprints', () => {
  const legacy = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } },
  ]);
  // 2 legacy attempts, no fingerprint anywhere → attempts 2, lastPrint null.
  assert.deepStrictEqual(priorAttemptState(legacy, 1), { attempts: 2, lastPrint: null });

  // A fingerprinted attempt followed by a legacy one: the LAST attempt decides → null.
  const printedThenLegacy = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, fingerprint: 'old' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1 } },
  ]);
  assert.deepStrictEqual(priorAttemptState(printedThenLegacy, 1), { attempts: 2, lastPrint: null });

  for (const fingerprint of ['', 42, null]) {
    const history = deepFreeze([{ feature: 'f', type: 'wave-attempt', data: { wave: 1, fingerprint } }]);
    assert.deepStrictEqual(priorAttemptState(history, 1), { attempts: 1, lastPrint: null });
  }
});

test('priorAttemptState ignores attempts and wave-failed events for a different wave', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'fail-tests', fingerprint: 'w1' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, attempt: 1, outcome: 'fail-tests', fingerprint: 'w2' } },
    { feature: 'f', type: 'wave-failed', data: { wave: 2, action: 'abort' } }, // wave 2's terminal, not wave 1's
    { feature: 'f', type: 'wave-attempt', data: { wave: 3, outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', data: { wave: '1', outcome: 'success' } }, // string wave ≠ 1
  ]);
  // Wave 1: only the first event counts → attempts 1, lastPrint 'w1'.
  assert.deepStrictEqual(priorAttemptState(history, 1), { attempts: 1, lastPrint: 'w1' });
  // Wave 4: nothing recorded.
  assert.deepStrictEqual(priorAttemptState(history, 4), PRIOR_ZERO);
});

test('priorAttemptState is zeroed on invalid history or wave input', () => {
  const history = deepFreeze([{ feature: 'f', type: 'wave-attempt', data: { wave: 1 } }]);
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(priorAttemptState(input, 1), PRIOR_ZERO);
  }
  for (const wave of [undefined, null, '1', NaN, Infinity]) {
    assert.deepStrictEqual(priorAttemptState(history, wave), PRIOR_ZERO);
  }
  assert.deepStrictEqual(priorAttemptState([null, { type: 'wave-attempt' }], 1), PRIOR_ZERO);
});

// ── deliverCompleted (#77) ───────────────────────────────────────────────────
// The rad-deliver exit-0 authority: a wave-complete for every wave 1..N
// ANYWHERE in the history (as resumeFrom counts them) AND a pr-opened after the
// LATEST deliver-started.

const ev = (type, data) => ({ feature: 'f', type, actor: 'harness', ...(data ? { data } : {}) });
const COMPLETE_RUN = [
  ev('approved'),
  ev('deliver-started'),
  ev('wave-attempt', { wave: 1, outcome: 'success' }),
  ev('wave-complete', { wave: 1 }),
  ev('wave-attempt', { wave: 2, outcome: 'success' }),
  ev('wave-complete', { wave: 2 }),
  ev('pr-opened'),
];

test('deliverCompleted is true for a complete latest run', () => {
  assert.equal(deliverCompleted(deepFreeze(COMPLETE_RUN), 2), true);
});

test('deliverCompleted is false when a wave-complete is missing', () => {
  const history = deepFreeze(COMPLETE_RUN.filter((e) => !(e.type === 'wave-complete' && e.data.wave === 2)));
  assert.equal(deliverCompleted(history, 2), false);
  // A string wave id never counts as wave 1.
  const stringWave = deepFreeze([ev('deliver-started'), ev('wave-complete', { wave: '1' }), ev('pr-opened')]);
  assert.equal(deliverCompleted(stringWave, 1), false);
});

test('deliverCompleted is false when pr-opened is missing', () => {
  assert.equal(deliverCompleted(deepFreeze(COMPLETE_RUN.filter((e) => e.type !== 'pr-opened')), 2), false);
});

test('deliverCompleted counts waves a prior run completed (resumed run)', () => {
  // Run 1 completed wave 1 then stopped; run 2 resumed, ran only wave 2, opened the PR.
  const resumed = deepFreeze([
    ev('approved'),
    ev('deliver-started'),
    ev('wave-attempt', { wave: 1, outcome: 'success' }),
    ev('wave-complete', { wave: 1 }),
    ev('deliver-stopped', { class: 'failed' }),
    ev('deliver-started'),
    ev('wave-attempt', { wave: 2, outcome: 'success' }),
    ev('wave-complete', { wave: 2 }),
    ev('pr-opened'),
  ]);
  assert.equal(deliverCompleted(resumed, 2), true);
  // A wave missing from the whole history is still not complete.
  assert.equal(deliverCompleted(resumed, 3), false);
});

test('deliverCompleted requires pr-opened after the latest deliver-started', () => {
  // A prior complete run, then a re-run that started and stopped: every wave is
  // complete somewhere, but the latest run never opened the PR.
  const history = deepFreeze([...COMPLETE_RUN, ev('deliver-started'), ev('deliver-stopped', { class: 'failed' })]);
  assert.equal(deliverCompleted(history, 2), false);
  // pr-opened only before the latest deliver-started does not count.
  const prBefore = deepFreeze([
    ev('pr-opened'),
    ev('deliver-started'),
    ev('wave-complete', { wave: 1 }),
  ]);
  assert.equal(deliverCompleted(prBefore, 1), false);
});

test('deliverCompleted is false on bad input and never throws', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.equal(deliverCompleted(input, 2), false);
  }
  for (const count of [0, -1, 1.5, NaN, '2', null, undefined]) {
    assert.equal(deliverCompleted(deepFreeze(COMPLETE_RUN), count), false);
  }
  assert.equal(deliverCompleted([null, 7, { type: 'wave-complete' }], 1), false);
  assert.equal(deliverCompleted(deepFreeze(COMPLETE_RUN.filter((e) => e.type !== 'deliver-started')), 2), false);
});

// ── modelTierSpend / modelTierAdvisories ─────────────────────────────────────
// Expected values are hand-computed from harness/test/fixtures/insights/tiered;
// the arithmetic is in comments.

const TIER_ZERO = { groups: {}, features: 0 };

/** One tier group, zeroed, overridden per case. */
const tierGroup = (overrides) => ({ waves: 0, features: 0, firstAttemptSuccess: 0, retried: 0, tokens: 0, unknownUsage: 0, ...overrides });

test('modelTierSpend is zeroed on empty, null, and non-array input', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(modelTierSpend(input), TIER_ZERO);
  }
});

test('modelTierSpend skips malformed events and never throws', () => {
  const history = deepFreeze([
    null,
    7,
    { type: 'wave-attempt' },
    { feature: '', type: 'wave-attempt', data: { wave: 1, outcome: 'success', usage: { input: 1 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: '1', outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', data: null },
    { feature: 'f', type: 'wave-started', data: { wave: 9, model: 'm' } }, // orphan: no attempt → not a wave
  ]);
  assert.deepStrictEqual(modelTierSpend(history), TIER_ZERO);
});

test('modelTierSpend groups the tiered fixture by declared / default / unrecorded model', () => {
  assert.deepStrictEqual(modelTierSpend(loadInsightsFixture('tiered')), {
    groups: {
      // alpha w1 (retried: fail-tests → success) + delta w2 (success).
      // Tokens: alpha w1 = (100+20+300+50) + (80+20+400+0 missing cacheWrite) = 970; delta w2 = 10+5+5 = 20 → 990.
      'claude-haiku-4-5': tierGroup({ waves: 2, features: 2, firstAttemptSuccess: 1, retried: 1, tokens: 990 }),
      // alpha w2: 500 + 100 + 200 cacheWrite = 800. delta w3 has wave-started only → not a wave.
      'claude-opus-4-8': tierGroup({ waves: 1, features: 1, firstAttemptSuccess: 1, tokens: 800 }),
      // beta w1 = 200+50+100 = 350; beta w2 = 60+40 = 100; delta w1 = 30+20 = 50 → 500.
      default: tierGroup({ waves: 3, features: 2, firstAttemptSuccess: 3, tokens: 500 }),
      // gamma w1: 2nd attempt has no usage → unknown, contributes 0 (not 120). gamma w2 = 40+10 = 50.
      unrecorded: tierGroup({ waves: 2, features: 1, firstAttemptSuccess: 1, retried: 1, tokens: 50, unknownUsage: 1 }),
    },
    features: 4, // alpha, beta, delta, gamma
  });
});

test('modelTierSpend picks the lowest explicit attempt as first, else log order', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-started', data: { wave: 1, attempt: 2 } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 2, outcome: 'fail-tests', usage: { input: 1 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 1, attempt: 1, outcome: 'success', usage: { input: 1 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, outcome: 'fail-tests', usage: { input: 1 } } },
    { feature: 'f', type: 'wave-attempt', data: { wave: 2, outcome: 'success', usage: { input: 1 } } },
  ]);
  assert.deepStrictEqual(modelTierSpend(history).groups, {
    // Wave 1: attempt 1 (logged second) is first → success.
    default: tierGroup({ waves: 1, features: 1, firstAttemptSuccess: 1, retried: 1, tokens: 2 }),
    // Wave 2: no ordinals → log order → fail-tests first.
    unrecorded: tierGroup({ waves: 1, features: 1, firstAttemptSuccess: 0, retried: 1, tokens: 2 }),
  });
});

test('modelTierAdvisories on the tiered fixture: downgrade default, upgrade haiku, never unrecorded', () => {
  const stats = modelTierSpend(loadInsightsFixture('tiered'));
  assert.deepStrictEqual(modelTierAdvisories(stats, { minFeatures: 2 }), [
    // default: 3/3 first-attempt success; 500 / 3 known waves.
    { kind: 'downgrade', model: 'default', features: 2, waves: 3, meanTokens: 500 / 3, unknownUsage: 0 },
    // haiku: retried 1/2 = 0.5 ≥ UPGRADE_RETRY_RATE; 990 / 2 = 495.
    { kind: 'upgrade', model: 'claude-haiku-4-5', features: 2, waves: 2, meanTokens: 495, unknownUsage: 0 },
  ]);
  // Floor 1: unrecorded (retried 1/2) would qualify for upgrade but is never
  // advised; opus is 100% first-attempt but not 'default' → no downgrade.
  const loose = modelTierAdvisories(stats, { minFeatures: 1 });
  assert.equal(loose.some((a) => a.model === 'unrecorded'), false);
  assert.equal(loose.some((a) => a.model === 'claude-opus-4-8'), false);
  assert.equal(loose.length, 2);
});

test('modelTierAdvisories returns [] when every group is below the feature floor', () => {
  const stats = modelTierSpend(loadInsightsFixture('tiered'));
  assert.deepStrictEqual(modelTierAdvisories(stats, { minFeatures: 3 }), []);
});

test('modelTierAdvisories upgrades at exactly UPGRADE_RETRY_RATE and not below it', () => {
  assert.equal(UPGRADE_RETRY_RATE, 0.5);
  const attempt = (feature, wave, outcome) =>
    ({ feature, type: 'wave-attempt', data: { wave, outcome, usage: { input: 10, output: 0 } } });
  const started = (feature, wave) => ({ feature, type: 'wave-started', data: { wave, model: 'm' } });
  const atRate = deepFreeze([
    started('a', 1), attempt('a', 1, 'fail-tests'), attempt('a', 1, 'success'),
    started('b', 1), attempt('b', 1, 'success'),
  ]);
  // retried 1 / waves 2 = 0.5 → upgrade; tokens (10+10) + 10 = 30 over 2 known waves = 15.
  assert.deepStrictEqual(modelTierAdvisories(modelTierSpend(atRate), { minFeatures: 2 }), [
    { kind: 'upgrade', model: 'm', features: 2, waves: 2, meanTokens: 15, unknownUsage: 0 },
  ]);
  const belowRate = deepFreeze([...atRate, started('c', 1), attempt('c', 1, 'success')]);
  // retried 1 / waves 3 ≈ 0.33 < 0.5 → nothing.
  assert.deepStrictEqual(modelTierAdvisories(modelTierSpend(belowRate), { minFeatures: 2 }), []);
});

test('modelTierAdvisories downgrades only default, and only at 100% first-attempt success', () => {
  const groups = {
    default: tierGroup({ waves: 4, features: 2, firstAttemptSuccess: 3, tokens: 40 }), // 75% → no
    m: tierGroup({ waves: 2, features: 2, firstAttemptSuccess: 2, tokens: 20 }), // 100% but declared → no
  };
  assert.deepStrictEqual(modelTierAdvisories({ groups }, { minFeatures: 1 }), []);
});

test('modelTierAdvisories meanTokens is null when every wave in the group has unknown usage', () => {
  const history = deepFreeze([
    { feature: 'a', type: 'wave-started', data: { wave: 1, model: 'm' } },
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } },
    { feature: 'a', type: 'wave-attempt', data: { wave: 1, outcome: 'success', usage: { input: 5 } } },
  ]);
  const stats = modelTierSpend(history);
  assert.deepStrictEqual(stats.groups.m, tierGroup({ waves: 1, features: 1, retried: 1, unknownUsage: 1 }));
  assert.deepStrictEqual(modelTierAdvisories(stats, { minFeatures: 1 }), [
    { kind: 'upgrade', model: 'm', features: 1, waves: 1, meanTokens: null, unknownUsage: 1 },
  ]);
});

test('modelTierAdvisories returns [] on malformed stats or opts', () => {
  const stats = modelTierSpend(loadInsightsFixture('tiered'));
  for (const bad of [null, undefined, 7, 'x', {}, { groups: null }, { groups: 'x' }]) {
    assert.deepStrictEqual(modelTierAdvisories(bad, { minFeatures: 1 }), []);
  }
  for (const opts of [undefined, null, 7, {}, { minFeatures: '2' }, { minFeatures: NaN }, { minFeatures: -1 }]) {
    assert.deepStrictEqual(modelTierAdvisories(stats, opts), []);
  }
  // A malformed group is skipped, not thrown on.
  const groups = { default: { waves: 'x' }, m: null, n: tierGroup({ waves: 0 }) };
  assert.deepStrictEqual(modelTierAdvisories({ groups }, { minFeatures: 0 }), []);
});

test('modelTierSpend and modelTierAdvisories never throw on the existing insights fixtures', () => {
  for (const feature of INSIGHTS_FIXTURE_FEATURES) {
    const stats = modelTierSpend(loadInsightsFixture(feature));
    // Pre-#119 fixtures have no wave-started → every wave is 'unrecorded'.
    assert.deepStrictEqual(Object.keys(stats.groups).filter((m) => m !== 'unrecorded'), []);
    assert.ok(Array.isArray(modelTierAdvisories(stats, { minFeatures: 1 })));
  }
});

// ---- latestStop / dormantStop (run-resumed audit support) --------------------

const stopped = (cls, reason, wave) =>
  ({ feature: 'f', type: 'deliver-stopped', data: wave === undefined ? { class: cls, reason } : { class: cls, reason, wave } });
const started = () => ({ feature: 'f', type: 'deliver-started', data: {} });

test('latestStop and dormantStop return null on an empty history', () => {
  assert.equal(latestStop([]), null);
  assert.equal(dormantStop([]), null);
});

test('a failed stop is the latest stop but never dormant', () => {
  const history = deepFreeze([started(), stopped('failed', 'agent-error', 1)]);
  assert.deepStrictEqual(latestStop(history), { class: 'failed', reason: 'agent-error', wave: 1 });
  assert.equal(dormantStop(history), null);
});

test('a needs-decision stop is both the latest and the dormant stop', () => {
  const history = deepFreeze([started(), stopped('needs-decision', 'doom-loop', 2)]);
  const expected = { class: 'needs-decision', reason: 'doom-loop', wave: 2 };
  assert.deepStrictEqual(latestStop(history), expected);
  assert.deepStrictEqual(dormantStop(history), expected);
});

test('a deliver-started after a needs-decision stop clears dormancy but not latestStop', () => {
  const history = deepFreeze([started(), stopped('needs-decision', 'doom-loop', 2), started()]);
  assert.deepStrictEqual(latestStop(history), { class: 'needs-decision', reason: 'doom-loop', wave: 2 });
  assert.equal(dormantStop(history), null);
});

test('with two stops the latest one wins', () => {
  const history = deepFreeze([
    started(), stopped('needs-decision', 'doom-loop', 1),
    started(), stopped('failed', 'agent-error', 2),
  ]);
  assert.deepStrictEqual(latestStop(history), { class: 'failed', reason: 'agent-error', wave: 2 });
  assert.equal(dormantStop(history), null);
});

test('latestStop and dormantStop throw on a non-array history', () => {
  for (const bad of [null, undefined, 7, 'x', {}]) {
    assert.throws(() => latestStop(bad), { message: 'latestStop: history must be an array' });
    assert.throws(() => dormantStop(bad), { message: 'dormantStop: history must be an array' });
  }
});

test('currentStop returns the stop data when no pr-opened follows it', () => {
  const history = [started(), stopped('failed', 'agent-error', 1)];
  assert.deepStrictEqual(currentStop(history), { class: 'failed', reason: 'agent-error', wave: 1 });
});

test('currentStop is null when a pr-opened comes after the stop', () => {
  const history = [started(), stopped('failed', 'agent-error', 1), { feature: 'f', type: 'pr-opened', data: {} }];
  assert.equal(currentStop(history), null);
});

test('currentStop returns the stop when it comes after the pr-opened', () => {
  const history = [{ feature: 'f', type: 'pr-opened', data: {} }, stopped('failed', 'agent-error', 2)];
  assert.deepStrictEqual(currentStop(history), { class: 'failed', reason: 'agent-error', wave: 2 });
});

test('currentStop is null with no stop and on an empty history', () => {
  assert.equal(currentStop([started(), { feature: 'f', type: 'pr-opened', data: {} }]), null);
  assert.equal(currentStop([]), null);
});

test('currentStop throws on a non-array history', () => {
  for (const bad of [null, undefined, 7, 'x', {}]) {
    assert.throws(() => currentStop(bad), { message: 'currentStop: history must be an array' });
  }
});

test('run-resumed is audit-only: it establishes no phase and leaves the folded phase unchanged', () => {
  const base = [{ feature: 'f', type: 'approved', data: {} }];
  const resumed = { feature: 'f', type: 'run-resumed',
    data: { context: 'use option B', recordedBy: 'a@b', stop: { class: 'needs-decision', reason: 'doom-loop' } } };
  assert.equal(phaseOf(deepFreeze([resumed])), null);
  assert.equal(phaseOf(deepFreeze([...base, resumed])), phaseOf(deepFreeze(base)));
  assert.equal(reduce(deepFreeze([...base, resumed])).phase, reduce(deepFreeze(base)).phase);
});

// ---- fileDeficitSignals / forecastForPaths (code-legibility proxies, #93) ----

const dAttempt = (feature, wave, outcome, tasks) =>
  ({ feature, type: 'wave-attempt', data: tasks === undefined ? { wave, outcome } : { wave, outcome, tasks } });
const dTask = (title, status) => ({ title, status });
const D_FILES = { A: ['src/a.js'], B: ['src/b.js'], AB: ['src/a.js', 'src/b.js'] };

test('DEFICITS is the frozen three-proxy vocabulary', () => {
  assert.deepStrictEqual([...DEFICITS], ['opaqueAbstraction', 'missingDocumentation', 'insufficientTesting']);
  assert.ok(Object.isFrozen(DEFICITS));
});

test('blocked_code alone yields only opaqueAbstraction', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-scope', [dTask('A', 'blocked_code')]),
    dAttempt('f2', 1, 'fail-scope', [dTask('A', 'blocked_code')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.deepStrictEqual(out.files, {
    'src/a.js': { opaqueAbstraction: { features: ['f1', 'f2'], waves: ['f1#1', 'f2#1'], attempts: 2 } },
  });
});

test('fail-then-pass on a later attempt yields only missingDocumentation, once', () => {
  const history = deepFreeze([
    dAttempt('f1', 2, 'fail-scope', [dTask('A', 'blocked_spec')]),
    dAttempt('f1', 2, 'success', [dTask('A', 'complete')]),
    dAttempt('f1', 2, 'success', [dTask('A', 'complete')]),
    dAttempt('f2', 1, 'fail-scope', [dTask('A', 'blocked_intent')]),
    dAttempt('f2', 1, 'success', [dTask('A', 'done_with_concerns')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.deepStrictEqual(out.files, {
    'src/a.js': { missingDocumentation: { features: ['f1', 'f2'], waves: ['f1#2', 'f2#1'], attempts: 2 } },
  });
});

test('a pass with no earlier failure is not missingDocumentation', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'success', [dTask('A', 'complete')]),
    dAttempt('f2', 1, 'success', [dTask('A', 'complete')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.deepStrictEqual(out.files, {});
  assert.equal(out.belowFloor, 0);
});

test('fail-tests alone yields only insufficientTesting for every listed task', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-tests', [dTask('A', 'complete'), dTask('B', 'complete')]),
    dAttempt('f2', 1, 'fail-tests', [dTask('A', 'complete'), dTask('B', 'complete')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  const expected = { insufficientTesting: { features: ['f1', 'f2'], waves: ['f1#1', 'f2#1'], attempts: 2 } };
  assert.deepStrictEqual(out.files, { 'src/a.js': expected, 'src/b.js': expected });
});

test('a file qualifying on two deficits reports both; each is floored independently', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-tests', [dTask('A', 'blocked_code')]),
    dAttempt('f2', 1, 'fail-tests', [dTask('A', 'blocked_code')]),
    dAttempt('f3', 1, 'success', [dTask('A', 'blocked_spec')]),
    dAttempt('f3', 1, 'success', [dTask('A', 'complete')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.deepStrictEqual(Object.keys(out.files['src/a.js']).sort(), ['insufficientTesting', 'opaqueAbstraction']);
  assert.equal(out.belowFloor, 0);
});

test('a file whose deficits are all below the floor is counted once in belowFloor', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-tests', [dTask('A', 'blocked_code')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.deepStrictEqual(out.files, {});
  assert.equal(out.belowFloor, 1);
  assert.equal(out.minFeatures, FILE_FAILURE_MIN_FEATURES);
  assert.deepStrictEqual(fileDeficitSignals(history, D_FILES, 1).files['src/a.js'].opaqueAbstraction.attempts, 1);
  assert.equal(fileDeficitSignals(history, D_FILES, 0).minFeatures, FILE_FAILURE_MIN_FEATURES);
  assert.equal(fileDeficitSignals(history, D_FILES, -3).minFeatures, FILE_FAILURE_MIN_FEATURES);
});

test('a two-file task attributes to each file once per record', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-scope', [dTask('AB', 'blocked_code')]),
    dAttempt('f2', 1, 'fail-scope', [dTask('AB', 'blocked_code')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.equal(out.files['src/a.js'].opaqueAbstraction.attempts, 2);
  assert.equal(out.files['src/b.js'].opaqueAbstraction.attempts, 2);
});

test('a contributing task whose title has no taskFiles entry is unattributable', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-scope', [dTask('Z', 'blocked_code'), dTask('Y', 'complete')]),
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.equal(out.unattributable, 1);
  assert.deepStrictEqual(out.files, {});
});

test('an attempt without a tasks array is unenriched; feature-less events contribute nothing', () => {
  const history = deepFreeze([
    dAttempt('f1', 1, 'fail-tests'),
    dAttempt('f2', 1, 'success'),
    { type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests' } },
    { type: 'wave-attempt', data: { wave: 1, outcome: 'fail-tests', tasks: [dTask('Z', 'blocked_code')] } },
  ]);
  const out = fileDeficitSignals(history, D_FILES);
  assert.equal(out.unenriched, 2);
  assert.equal(out.unattributable, 0);
});

test('waves evidence is sorted and deduplicated', () => {
  const history = deepFreeze([
    dAttempt('f2', 3, 'fail-scope', [dTask('A', 'blocked_code')]),
    dAttempt('f2', 3, 'fail-scope', [dTask('A', 'blocked_code')]),
    dAttempt('f1', 2, 'fail-scope', [dTask('A', 'blocked_code')]),
    dAttempt('f1', 1, 'fail-scope', [dTask('A', 'blocked_code')]),
  ]);
  const entry = fileDeficitSignals(history, D_FILES).files['src/a.js'].opaqueAbstraction;
  assert.deepStrictEqual(entry.waves, ['f1#1', 'f1#2', 'f2#3']);
  assert.deepStrictEqual(entry.features, ['f1', 'f2']);
  assert.equal(entry.attempts, 4);
});

test('fileDeficitSignals returns the zeroed shape on bad input and never throws', () => {
  const zeroed = { files: {}, unattributable: 0, unenriched: 0, belowFloor: 0, minFeatures: FILE_FAILURE_MIN_FEATURES };
  for (const bad of [null, undefined, 7, 'x', {}]) {
    assert.deepStrictEqual(fileDeficitSignals(bad, D_FILES), zeroed);
  }
  for (const bad of [null, undefined, 7, 'x', []]) {
    assert.deepStrictEqual(fileDeficitSignals([dAttempt('f1', 1, 'fail-tests')], bad), zeroed);
  }
  assert.deepStrictEqual(fileDeficitSignals([null, 1, { type: 'wave-attempt' }], D_FILES), zeroed);
});

test('forecastForPaths intersects signals, drops no-signal paths, and preserves input order', () => {
  const signals = {
    files: {
      'src/a.js': { opaqueAbstraction: { features: ['f1', 'f2'], waves: ['f1#1', 'f2#1'], attempts: 2 } },
      'src/b.js': { insufficientTesting: { features: ['f1', 'f2'], waves: ['f1#1', 'f2#1'], attempts: 2 } },
    },
  };
  assert.deepStrictEqual(forecastForPaths(signals, ['src/b.js', 'src/none.js', 'src/a.js', 'src/b.js']), [
    { path: 'src/b.js', deficits: signals.files['src/b.js'] },
    { path: 'src/a.js', deficits: signals.files['src/a.js'] },
  ]);
  assert.deepStrictEqual(forecastForPaths(signals, []), []);
});

test('forecastForPaths returns [] on non-object signals or non-array paths', () => {
  for (const bad of [null, undefined, 7, 'x']) assert.deepStrictEqual(forecastForPaths(bad, ['src/a.js']), []);
  for (const bad of [null, undefined, 'src/a.js', {}]) assert.deepStrictEqual(forecastForPaths({ files: {} }, bad), []);
  assert.deepStrictEqual(forecastForPaths({ files: null }, ['src/a.js']), []);
});

// ── providerSpend ────────────────────────────────────────────────────────────
// Expected values are hand-computed from harness/test/fixtures/insights/provider;
// the arithmetic is in comments.

const PROVIDER_ZERO = { groups: {}, features: 0 };

/** One provider group, zeroed, overridden per case. */
const providerGroup = (overrides) => ({ attempts: 0, passed: 0, retries: 0, tokens: 0, unknownUsage: 0, features: 0, ...overrides });

test('providerSpend is zeroed on empty, null, and non-array input', () => {
  for (const input of [[], null, undefined, 'x', 7, {}, { length: 2 }]) {
    assert.deepStrictEqual(providerSpend(input), PROVIDER_ZERO);
  }
});

test('providerSpend skips malformed events and never throws', () => {
  const history = deepFreeze([
    null,
    7,
    'wave-attempt',
    { type: 'wave-attempt' },
    { feature: '', type: 'wave-attempt', data: { outcome: 'success', agent: { adapter: 'sdk' } } },
    { feature: 7, type: 'wave-attempt', data: { outcome: 'success' } },
    { feature: 'f', type: 'wave-attempt', data: null },
    { feature: 'f', type: 'wave-attempt', data: 'x' },
    { feature: 'f', type: 'wave-started', data: { wave: 1, agent: { adapter: 'sdk' } } },
  ]);
  assert.deepStrictEqual(providerSpend(history), PROVIDER_ZERO);
});

test('providerSpend groups the provider fixture by adapter/model per attempt', () => {
  assert.deepStrictEqual(providerSpend(loadInsightsFixture('provider')), {
    groups: {
      // alpha w1 a1 (success, 100+50) + alpha w2 a1 (fail-tests, 200+100+300 cacheRead) → 150 + 600 = 750.
      'command/claude-sonnet-4-6': providerGroup({ attempts: 2, passed: 1, tokens: 750, features: 1 }),
      // alpha w2 a2 resumed on sdk (400+100+50 cacheWrite = 550) + beta a1 (15, fail-timeout) + beta a2 (30) → 595.
      // Retries: alpha w2 a2 and beta a2.
      'sdk/claude-opus-4-8': providerGroup({ attempts: 3, passed: 2, retries: 2, tokens: 595, features: 2 }),
      // gamma: acp applies no model → <adapter>/none. 70 + 30 = 100.
      'acp/none': providerGroup({ attempts: 1, passed: 1, tokens: 100, features: 1 }),
      // delta legacy untagged: w1 = 40 + 10 = 50; w2 has no usage → unknownUsage, adds 0. data:null line skipped.
      unknown: providerGroup({ attempts: 2, passed: 2, tokens: 50, unknownUsage: 1, features: 1 }),
    },
    features: 4, // alpha, beta, gamma, delta
  });
});

test('providerSpend buckets a malformed agent tag as unknown and a blank model as none', () => {
  const history = deepFreeze([
    { feature: 'f', type: 'wave-attempt', data: { attempt: 1, outcome: 'success', agent: null } },
    { feature: 'f', type: 'wave-attempt', data: { attempt: 1, outcome: 'success', agent: { adapter: '' } } },
    { feature: 'f', type: 'wave-attempt', data: { attempt: '2', outcome: 'success', agent: { adapter: 'command', model: '' } } },
    { feature: 'f', type: 'wave-attempt', data: { attempt: 3, outcome: 'fail-tests', agent: { adapter: 'command', model: 7 } } },
  ]);
  assert.deepStrictEqual(providerSpend(history).groups, {
    unknown: providerGroup({ attempts: 2, passed: 2, unknownUsage: 2, features: 1 }),
    // attempt '2' is not an integer → not a retry; attempt 3 is.
    'command/none': providerGroup({ attempts: 2, passed: 1, retries: 1, unknownUsage: 2, features: 1 }),
  });
});

test('existing folds are identical on the provider fixture with and without agent keys', () => {
  const tagged = deepFreeze(loadInsightsFixture('provider'));
  const stripped = deepFreeze(
    tagged.map((event) => {
      if (event.type !== 'wave-attempt' || !event.data || !('agent' in event.data)) return event;
      const { agent, ...data } = event.data;
      return { ...event, data };
    }),
  );
  assert.equal(JSON.stringify(stripped).includes('"agent"'), false);
  assert.equal(JSON.stringify(tagged).includes('"agent"'), true);
  const folds = { waveReliability, totalUsage, cacheUsage, modelTierSpend, retryCounts, reduce };
  for (const [name, fold] of Object.entries(folds)) {
    assert.deepStrictEqual(fold(tagged), fold(stripped), name);
  }
});

// ─── `landed` delivery marker (AC#1, AC#2, AC#5) ───
const lev = (type, data) => ({ feature: 'f', type, actor: 'harness', ts: 't', ...(data ? { data } : {}) });

test('landed maps to the delivered phase exactly as pr-opened does', () => {
  const landed = [lev('approved'), lev('deliver-started'), lev('landed')];
  const opened = [lev('approved'), lev('deliver-started'), lev('pr-opened')];
  assert.equal(phaseOf(landed), 'delivered');
  assert.equal(reduce(landed).phase, reduce(opened).phase);
});

test('isDeliveryMarker recognises pr-opened and landed only, never throws', () => {
  assert.deepEqual([...DELIVERY_MARKER_TYPES], ['pr-opened', 'landed']);
  assert.equal(isDeliveryMarker(lev('pr-opened')), true);
  assert.equal(isDeliveryMarker(lev('landed')), true);
  assert.equal(isDeliveryMarker(lev('approved')), false);
  for (const bad of [null, undefined, 0, '', 'landed', {}]) assert.equal(isDeliveryMarker(bad), false);
});

test('deliverCompleted treats a later landed like a later pr-opened', () => {
  const run = (marker) => deepFreeze([
    lev('deliver-started'), lev('wave-complete', { wave: 1 }), lev(marker),
  ]);
  assert.equal(deliverCompleted(run('landed'), 1), true);
  assert.equal(deliverCompleted(run('landed'), 1), deliverCompleted(run('pr-opened'), 1));
});

test('deliverCompleted: landed before any deliver-started is not completion', () => {
  const history = deepFreeze([lev('landed'), lev('wave-complete', { wave: 1 })]);
  assert.equal(deliverCompleted(history, 1), false);
  assert.equal(deliverCompleted(deepFreeze([lev('landed'), lev('deliver-started'), lev('wave-complete', { wave: 1 })]), 1), false);
});

test('deliverCompleted: both markers present is completion without double counting', () => {
  const history = deepFreeze([
    lev('deliver-started'), lev('wave-complete', { wave: 1 }), lev('pr-opened'), lev('landed'),
  ]);
  assert.equal(deliverCompleted(history, 1), true);
  assert.equal(phaseOf(history), 'delivered');
});

test('deliverCompleted with landed: empty or non-array history is false and never throws', () => {
  for (const input of [[], null, undefined, 'landed', 7, {}]) {
    assert.equal(deliverCompleted(input, 1), false);
  }
});

test('currentStop is null when a landed comes after the stop', () => {
  const history = [started(), stopped('failed', 'agent-error', 1), { feature: 'f', type: 'landed', data: {} }];
  assert.equal(currentStop(history), null);
});

test('currentStop keeps the stop when it comes after a landed', () => {
  const history = [{ feature: 'f', type: 'landed', data: {} }, stopped('failed', 'agent-error', 2)];
  assert.deepStrictEqual(currentStop(history), { class: 'failed', reason: 'agent-error', wave: 2 });
});

test('currentStop with landed: both markers after the stop still supersede once', () => {
  const history = [started(), stopped('failed', 'agent-error', 1), lev('pr-opened'), lev('landed')];
  assert.equal(currentStop(history), null);
});

test('currentStop with landed: empty history is null, non-array throws', () => {
  assert.equal(currentStop([]), null);
  assert.throws(() => currentStop(null), { message: 'currentStop: history must be an array' });
});
