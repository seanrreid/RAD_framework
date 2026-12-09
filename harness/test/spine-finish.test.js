import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverSpine, parseLandedLine } from '../spine.js';
import { loadMatrix } from '../matrix.js';
import { classifyStop } from '../stops.js';

const MATRIX = loadMatrix();

const FINISH_FAILED = 'finish-failed';
const OPEN_PR = 'scripts/open-pr.sh';
const CHECK_SCOPE = 'scripts/check-scope.sh';

/** In-memory fake StateStore, copied from spine-prepare.test.js. The fake does
 * not validate transitions, so "no append after pr-opened" is asserted directly. */
function makeFakeState({ plan, seed = [] }) {
  const appended = [...seed];
  return {
    appended,
    async gate() {
      return { passed: true, reason: 'ok', satisfiedBy: { actor: 'architect' } };
    },
    append(event) {
      appended.push(event);
    },
    plan() {
      return plan;
    },
    history() {
      return appended;
    },
  };
}

function fixedClock() {
  let i = 0;
  return () => `t${i++}`;
}

/** Run the spine over a two-wave plan; every sh call (and, via `withCalls`,
 * every finish step) is recorded in order into `calls`. `withCalls(calls)`
 * returns extra options to override/extend the defaults. */
async function run(withCalls = () => ({})) {
  const state = makeFakeState({ plan: { waves: [{ n: 1 }, { n: 2 }] } });
  const calls = [];
  const result = await deliverSpine({
    feature: 'demo',
    state,
    docs: {},
    matrix: MATRIX,
    gates: {},
    runWave: async () => ({ outcome: 'success' }),
    sh: (script) => {
      calls.push(script);
      return { status: 0 };
    },
    now: fixedClock(),
    ...withCalls(calls),
  });
  return { result, state, calls, types: state.appended.map((e) => e.type) };
}

/** A finish port whose steps record into `calls` and return the given result
 * (or throw it, when it is an Error). */
function makeFinish(
  calls,
  { before = { ok: true, data: {} }, after = { ok: true, data: {} }, afterLand = { ok: true, data: {} } },
) {
  const step = (name, outcome) => async () => {
    calls.push(name);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return {
    beforePr: step('beforePr', before),
    afterPr: step('afterPr', after),
    afterLand: step('afterLand', afterLand),
  };
}

const runWithFinish = (opts = {}) => run((calls) => ({ finish: makeFinish(calls, opts) }));

/** The post-check tail of the call log: per-wave checks also run through `sh`,
 * so start at the LAST check-scope call (the post-check one). */
const postCheckTail = (calls) => calls.slice(calls.lastIndexOf(CHECK_SCOPE));

const lastOf = (state) => state.appended[state.appended.length - 1];

test('absent finish port → event sequence and script calls identical to a baseline run', async () => {
  const baseline = await run();
  const withNull = await run(() => ({ finish: null }));
  assert.deepEqual(withNull.state.appended, baseline.state.appended);
  assert.deepEqual(withNull.calls, baseline.calls);
  assert.deepEqual(withNull.result, baseline.result);
  assert.deepEqual(baseline.result, { ok: true, waves: 2 });
  assert.equal(lastOf(baseline.state).type, 'pr-opened');
});

test('order: check-scope → beforePr → open-pr → pr-opened → afterPr; success result unchanged', async () => {
  const { result, state, calls } = await runWithFinish();
  assert.deepEqual(postCheckTail(calls), [CHECK_SCOPE, 'beforePr', OPEN_PR, 'afterPr']);
  assert.deepEqual(result, { ok: true, waves: 2 });
  assert.equal(lastOf(state).type, 'pr-opened');
});

for (const [label, before] of [
  ['ok:false', { ok: false, detail: 'push refused' }],
  ['throws', new Error('push refused')],
]) {
  test(`beforePr ${label} → deliver-stopped failed/finish-failed, no open-pr.sh, no pr-opened`, async () => {
    const { result, state, calls, types } = await runWithFinish({ before });
    assert.deepEqual(postCheckTail(calls), [CHECK_SCOPE, 'beforePr']);
    assert.ok(!calls.includes(OPEN_PR));
    assert.ok(!types.includes('pr-opened'));
    assert.deepEqual(result, { stopped: FINISH_FAILED, ok: false, detail: 'push refused', reason: 'push refused' });
    const stop = lastOf(state);
    assert.equal(stop.type, 'deliver-stopped');
    assert.equal(stop.data.class, 'failed');
    assert.equal(stop.data.reason, FINISH_FAILED);
    assert.equal(stop.data.detail, 'push refused');
    assert.equal(stop.data.decision, 'finishing the run failed: push refused; re-run rad deliver to finish');
  });
}

for (const [label, after] of [
  ['ok:false', { ok: false, detail: 'label failed' }],
  ['throws', new Error('label failed')],
]) {
  test(`afterPr ${label} → finish-failed result with afterPr:true, nothing appended after pr-opened`, async () => {
    const { result, state, calls, types } = await runWithFinish({ after });
    assert.deepEqual(postCheckTail(calls), [CHECK_SCOPE, 'beforePr', OPEN_PR, 'afterPr']);
    assert.deepEqual(result, {
      ok: false,
      stopped: FINISH_FAILED,
      detail: 'label failed',
      reason: 'label failed',
      afterPr: true,
    });
    assert.equal(lastOf(state).type, 'pr-opened');
    assert.ok(!types.includes('deliver-stopped'));
  });
}

test('afterPr ok:false without detail → detail undefined, still no append after pr-opened', async () => {
  const { result, state } = await runWithFinish({ after: { ok: false } });
  assert.equal(result.stopped, FINISH_FAILED);
  assert.equal(result.afterPr, true);
  assert.equal(result.detail, undefined);
  assert.equal(lastOf(state).type, 'pr-opened');
});

test('finish-failed decision renders detail, and `unknown` when detail is missing or empty', () => {
  assert.deepEqual(classifyStop({ stopped: FINISH_FAILED, detail: 'boom' }), {
    class: 'failed',
    reason: FINISH_FAILED,
    decision: 'finishing the run failed: boom; re-run rad deliver to finish',
  });
  for (const detail of [undefined, null, '']) {
    assert.equal(
      classifyStop({ stopped: FINISH_FAILED, detail }).decision,
      'finishing the run failed: unknown; re-run rad deliver to finish',
    );
  }
});

// ---- land path ----------------------------------------------------------

const LAND = 'scripts/land.sh';
const BASE_SHA = 'a'.repeat(40);
const HEAD_SHA = 'b'.repeat(40);
const LANDED_LINE = `landed base=${BASE_SHA} head=${HEAD_SHA}`;

/** Run with land on; `landResult` is what the stubbed land.sh returns. */
function runLand(landResult, extra = {}) {
  return run((calls) => ({
    land: true,
    landBase: 'main',
    finish: makeFinish(calls, extra.finishOpts ?? {}),
    sh: (script) => {
      calls.push(script);
      return script === LAND ? landResult : { status: 0 };
    },
  }));
}

test('land on, exit 0 + landed line → tail, landed event data, no open-pr, no pr-opened', async () => {
  const { result, state, calls, types } = await runLand({ status: 0, stdout: `noise\n${LANDED_LINE}\n` });
  assert.deepEqual(postCheckTail(calls), [CHECK_SCOPE, 'beforePr', LAND, 'afterLand']);
  assert.ok(!calls.includes(OPEN_PR));
  assert.ok(!types.includes('pr-opened'));
  const landed = lastOf(state);
  assert.equal(landed.type, 'landed');
  assert.deepEqual(landed.data, { base: BASE_SHA, head: HEAD_SHA });
  assert.deepEqual(result, { ok: true, waves: 2, landed: { base: BASE_SHA, head: HEAD_SHA } });
});

test('land on, exit 3 → open-pr runs and pr-opened appended as today; no landed', async () => {
  const { result, state, calls, types } = await runLand({ status: 3, stdout: '' });
  assert.deepEqual(postCheckTail(calls), [CHECK_SCOPE, 'beforePr', LAND, OPEN_PR, 'afterPr']);
  assert.ok(!types.includes('landed'));
  assert.equal(lastOf(state).type, 'pr-opened');
  assert.deepEqual(result, { ok: true, waves: 2 });
});

test('land on, other non-zero → finish-failed, no landed/pr-opened/open-pr', async () => {
  const { result, state, calls, types } = await runLand({ status: 1, stdout: '', stderr: 'push rejected' });
  assert.equal(result.stopped, FINISH_FAILED);
  assert.match(result.detail, /land\.sh exited 1: push rejected/);
  assert.ok(!calls.includes(OPEN_PR));
  assert.ok(!types.includes('landed') && !types.includes('pr-opened'));
  assert.equal(lastOf(state).type, 'deliver-stopped');
  assert.equal(lastOf(state).data.detail, result.detail);
});

for (const [label, stdout] of [
  ['empty', ''],
  ['garbled', 'landed base=zzz head=yyy'],
  ['short sha', `landed base=${'a'.repeat(39)} head=${HEAD_SHA}`],
  ['landed line not last', `${LANDED_LINE}\ntrailing noise`],
  ['undefined', undefined],
]) {
  test(`land on, exit 0 with ${label} stdout → finish-failed naming the base branch`, async () => {
    const { result, calls, types } = await runLand({ status: 0, stdout });
    assert.equal(result.stopped, FINISH_FAILED);
    assert.match(result.detail, /push may already have happened/);
    assert.match(result.detail, /main/);
    assert.ok(!calls.includes(OPEN_PR));
    assert.ok(!types.includes('landed') && !types.includes('pr-opened'));
  });
}

test('afterLand failure → finish-failed with afterPr:true, nothing appended after landed', async () => {
  const { result, state } = await runLand(
    { status: 0, stdout: LANDED_LINE },
    { finishOpts: { afterLand: { ok: false, detail: 'push rejected' } } },
  );
  assert.deepEqual(result, { ok: false, stopped: FINISH_FAILED, detail: 'push rejected', reason: 'push rejected', afterPr: true });
  assert.equal(lastOf(state).type, 'landed');
});

test('land off (default) never calls land.sh', async () => {
  const { calls } = await runWithFinish();
  assert.ok(!calls.includes(LAND));
});

test('parseLandedLine: final line only, trailing newline ok, non-string null', () => {
  assert.deepEqual(parseLandedLine(`x\n${LANDED_LINE}\n\n`), { base: BASE_SHA, head: HEAD_SHA });
  assert.equal(parseLandedLine(null), null);
  assert.equal(parseLandedLine(''), null);
});
