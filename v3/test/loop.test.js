// M4c-1 the gate loop: preconditions, the gate step, delivery and non-retry endings (M4c-1 R4-R8, R15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { init, assistant, result, MODEL, GOOD_STREAM } from './helpers/launchrepo.js';
import { attempt, loopRepo, types, ofType, events, wsGit, readReport, GOOD, WRONG, SPEC } from './helpers/loopfix.js';
import { runLoop } from '../src/loop.js';
import { appendEvent } from '../src/events.js';
import { makeRepo } from './helpers/gitrepo.js';

const blockedAttempt = (reason = ['stuck', 'here']) => ({
  steps: [{ print: [init()] }, { sleep: 300 }, { rad: ['blocked', ...reason] }, { sleep: 60000 }],
});

// ---- R4: the command and its preconditions ----

test('[R4][E24] a spec with no run-start is refused no-run and starts nothing', (t) => {
  const L = loopRepo([attempt()], { started: false });
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'no-run');
  assert.equal(L.fake.calls(), 0);
});

test('[R4][E24] an unknown --run id is refused no-run and starts nothing', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  const out = L.loop(['--run', 'run-nope']);
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'no-run');
  assert.equal(L.fake.calls(), 0);
});

test('[R4][E24] a second run for the same run id is refused already-launched and starts nothing', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  const again = L.loop();
  assert.equal(again.status, 1, again.stderr);
  assert.equal(again.json.reason, 'already-launched');
  assert.equal(L.fake.calls(), 1);
  assert.equal(ofType(L, 'run-end').length, 1);
});

test('[R4] an empty prompt, a missing --prompt-file or an unknown flag exits 2 and writes no event', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  writeFileSync(L.promptFile, '  \n');
  assert.equal(L.loop().status, 2);
  assert.equal(L.run(['run', '--spec', SPEC, '--config', L.configPath]).status, 2);
  assert.equal(L.run(['run', '--spec', SPEC, '--prompt-file', L.promptFile, '--nope']).status, 2);
  assert.deepEqual(types(L), ['approved', 'run-start']);
  assert.equal(L.fake.calls(), 0);
});

// ---- R5: outcomes that end the run without the gate ----

test('[R5][E16] a blocked first attempt ends the run blocked, with no gate and no retry', (t) => {
  const L = loopRepo([blockedAttempt(), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.type, 'run-end');
  assert.equal(out.json.result, 'blocked');
  assert.equal(out.json.reason, 'stuck here');
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'blocked', 'session-end', 'run-end']);
  assert.equal(L.fake.calls(), 1);
});

test('[R5][E16] a blocked later attempt ends the run blocked and starts no more sessions', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), blockedAttempt(['cannot', 'fix']), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'blocked');
  assert.equal(out.json.reason, 'cannot fix');
  assert.equal(out.json.attempts, 2);
  assert.equal(ofType(L, 'gate-result').length, 1);
  assert.deepEqual(ofType(L, 'session-end').map((e) => [e.attempt, e.outcome]), [[1, 'completed'], [2, 'blocked']]);
  assert.equal(L.fake.calls(), 2);
});

const STOPPERS = {
  'over-budget': { steps: [{ print: [init(), assistant(), result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.5 })] }, { exit: 1 }] },
  'session-error': { steps: [{ print: [init(), assistant(), result({ is_error: true, result: 'Not logged in' })] }, { exit: 1 }] },
  'no-result': { steps: [{ print: [init(), assistant()] }, { exit: 3 }] },
};

test('[R5][E17] an over-budget, errored or result-less session ends the run with that outcome, no gate, no retry', (t) => {
  for (const [outcome, scenario] of Object.entries(STOPPERS)) {
    const L = loopRepo([scenario, attempt()]);
    t.after(L.cleanup);
    const out = L.loop();
    assert.equal(out.status, 1, `${outcome}: ${out.stderr}`);
    assert.equal(out.json.result, outcome);
    assert.equal(ofType(L, 'gate-result').length, 0, outcome);
    assert.equal(L.fake.calls(), 1, outcome);
    assert.equal(types(L).at(-1), 'run-end');
  }
});

test('[R5][E17] a timeout ends the run timeout, with no gate and no retry', async (t) => {
  const L = loopRepo([{ steps: [{ print: [init()] }, { sleep: 60000 }] }, attempt()]);
  t.after(L.cleanup);
  const started = Date.now();
  const out = await runLoop({ repo: L.repo.dir, spec: SPEC, promptFile: L.promptFile, config: L.configPath, ceilingMsOverride: 500 });
  assert.equal(out.ok, true);
  assert.equal(out.event.result, 'timeout');
  assert.ok(Date.now() - started < 10000);
  assert.equal(ofType(L, 'gate-result').length, 0);
  assert.equal(L.fake.calls(), 1);
});

test('[R4][R5][E27] launch still runs one session, commits nothing, runs no gate and ends no run', (t) => {
  const L = loopRepo([{ lines: GOOD_STREAM }]);
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  assert.equal(wsGit(L, 'rev-parse', 'HEAD'), L.runStart.snapshot);
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end']);
});

// ---- R6: commit and gate ----

test('[R6] a completed attempt is committed to the run branch by rad, leaving a clean workspace', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.equal(wsGit(L, 'branch', '--show-current'), `rad/${L.runId}`);
  assert.equal(wsGit(L, 'rev-parse', 'HEAD^'), L.runStart.snapshot);
  assert.equal(wsGit(L, 'log', '-1', '--format=%an'), 'rad');
  assert.equal(wsGit(L, 'status', '--porcelain'), '');
  assert.equal(wsGit(L, 'show', 'HEAD:src/app.js'), 'hi');
});

test('[R6][E1] a session that changes nothing is not committed and fails the gate on an empty diff', (t) => {
  const L = loopRepo([attempt({ write: {} })], { config: { retries: 0 } });
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'retries-exhausted');
  assert.equal(wsGit(L, 'rev-parse', 'HEAD'), L.runStart.snapshot);
  const gate = ofType(L, 'gate-result')[0];
  assert.equal(gate.pass, false);
  assert.ok(gate.failures.some((f) => f.reason === 'empty-diff'));
  assert.equal(gate.head, L.runStart.snapshot);
});

test('[R6][E2] a missing or whitespace-only decision log is a gate failure, and writing it makes the retry pass', (t) => {
  for (const log of [null, ' \n\t\n']) {
    const L = loopRepo([attempt({ log }), attempt({ write: {}, log: 'now written' })]);
    t.after(L.cleanup);
    const out = L.loop();
    assert.equal(out.status, 0, `${JSON.stringify(log)}: ${out.stderr}`);
    assert.equal(out.json.result, 'delivered');
    const [first, second] = ofType(L, 'gate-result');
    assert.equal(first.pass, false);
    assert.deepEqual(first.failures.map((f) => f.reason), ['decision-log']);
    assert.equal(second.pass, true);
  }
});

test('[R6] a failing check fails the attempt even when the log and diff are fine', (t) => {
  const L = loopRepo([attempt({ write: WRONG() })], { config: { retries: 0 } });
  t.after(L.cleanup);
  assert.equal(L.loop().status, 1);
  const gate = ofType(L, 'gate-result')[0];
  assert.deepEqual(gate.failures.map((f) => [f.reason, f.id]), [['check-failed', 'C1']]);
});

// ---- R7: the gate-result event ----

test('[R7][E22] a gate-result carries the run, attempt, verdict, lines, cap, tamper, model and head', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  const g = ofType(L, 'gate-result')[0];
  assert.equal(g.runId, L.runId);
  assert.equal(g.attempt, 1);
  assert.equal(g.pass, true);
  assert.deepEqual(g.failures, []);
  assert.equal(g.reviewableLines, 4);
  assert.equal(g.budget, 400);
  assert.deepEqual(g.tamper, []);
  assert.equal(g.model, MODEL);
  assert.equal(g.head, wsGit(L, 'rev-parse', 'HEAD'));
});

test('[R7][E23] a session that edits a frozen file is restored by the gate and the tamper is recorded', (t) => {
  const L = loopRepo([attempt({ write: { ...GOOD, 'frozen/ok.js': 'process.exit(1); // edited\n' } })]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 0, out.stderr);
  const g = ofType(L, 'gate-result')[0];
  assert.deepEqual(g.tamper, [{ kind: 'modified', path: 'frozen/ok.js' }]);
});

test('[R7] the failures in a gate-result keep the check id and exit code', (t) => {
  const L = loopRepo([attempt({ write: WRONG() })], { config: { retries: 0 } });
  t.after(L.cleanup);
  L.loop();
  const f = ofType(L, 'gate-result')[0].failures[0];
  assert.equal(f.reason, 'check-failed');
  assert.equal(f.id, 'C1');
  assert.equal(f.exit, 1);
});

// ---- R8: delivery ----

test('[R8][R15][E9][E25] a first-attempt pass is delivered: events, exit 0, and the source repo untouched', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  const before = L.repo.state();
  const out = L.loop();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'run-end');
  assert.equal(out.json.runId, L.runId);
  assert.equal(out.json.result, 'delivered');
  assert.equal(out.json.reason, null);
  assert.equal(out.json.attempts, 1);
  assert.equal(out.json.head, wsGit(L, 'rev-parse', 'HEAD'));
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end', 'gate-result', 'run-end']);
  assert.deepEqual(L.repo.state(), before);
  assert.equal(L.repo.git('branch', '--list', 'rad/*'), '');
  assert.equal(wsGit(L, 'remote'), '');
});

test('[R8] a delivered run keeps its workspace, branch and report', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.ok(existsSync(join(L.dir(), 'work', '.git')));
  const report = readReport(L);
  assert.equal(report.result, 'delivered');
  assert.equal(report.branch, `rad/${L.runId}`);
});

// ---- R15: events and report ----

test('[R15] the event log accepts gate-result and run-end and still rejects an unknown type', () => {
  const repo = makeRepo();
  try {
    repo.write('a', 'a\n').commit('init');
    assert.equal(appendEvent(repo.dir, SPEC, { type: 'gate-result', runId: 'r' }).type, 'gate-result');
    assert.equal(appendEvent(repo.dir, SPEC, { type: 'run-end', runId: 'r' }).type, 'run-end');
    assert.throws(() => appendEvent(repo.dir, SPEC, { type: 'bogus' }));
  } finally {
    repo.cleanup();
  }
});

test('[R15][E26] run-end is last and appears once; the report attempts match the gate-results', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.equal(ofType(L, 'run-end').length, 1);
  assert.equal(events(L).at(-1).type, 'run-end');
  const report = readReport(L);
  assert.equal(report.result, 'delivered');
  const gates = ofType(L, 'gate-result');
  assert.deepEqual(report.attempts.map((a) => [a.attempt, a.outcome, a.pass, a.reviewableLines, a.failures]),
    gates.map((g, i) => [i + 1, 'completed', g.pass, g.reviewableLines, g.failures.map((f) => f.reason)]));
});

test('[R15][E26] a blocked run also ends with exactly one run-end and a report that says so', (t) => {
  const L = loopRepo([blockedAttempt()]);
  t.after(L.cleanup);
  L.loop();
  assert.equal(ofType(L, 'run-end').length, 1);
  assert.equal(events(L).at(-1).type, 'run-end');
  const report = readReport(L);
  assert.equal(report.result, 'blocked');
  assert.deepEqual(report.attempts.map((a) => [a.attempt, a.outcome]), [[1, 'blocked']]);
});
