// M4c-1 retries: resume, the retry message, shared ceilings, no-progress, exhaustion (M4c-1 R9-R14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init, assistant, result, MODEL, SESSION_ID } from './helpers/launchrepo.js';
import { attempt, loopRepo, types, ofType, wsGit, GOOD, WRONG, SPEC } from './helpers/loopfix.js';
import { runLoop } from '../src/loop.js';
import { buildRetryMessage } from '../src/retry-message.js';

const budgetFlag = (argv) => Number(argv[argv.indexOf('--max-budget-usd') + 1]);
const COMMANDS = { C1: 'node frozen/a.js', C2: 'node frozen/b.js --flag' };
const msg = (gate, extra = {}) => buildRetryMessage({ attempt: 1, max: 3, gate, commands: COMMANDS, ...extra });
const gateOf = (failures, extra = {}) => ({ failures, perFile: [], reviewableLines: 10, budget: 400, ...extra });

// ---- R9: resuming the same session ----

test('[R9][E10] a failed attempt is resumed in the same session and the retry can pass', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.result, 'delivered');
  assert.equal(out.json.attempts, 2);
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end', 'gate-result', 'session-end', 'gate-result', 'run-end']);
  const ends = ofType(L, 'session-end');
  assert.deepEqual(ends.map((e) => e.attempt), [1, 2]);
  assert.deepEqual(ends.map((e) => e.sessionId), [SESSION_ID, SESSION_ID]);
  assert.deepEqual(ofType(L, 'gate-result').map((g) => [g.attempt, g.pass]), [[1, false], [2, true]]);
  assert.equal(L.fake.calls(), 2);
});

test('[R9][R2][E7] the resumed command line is --resume <id> after the failing output, with the rest unchanged', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt()]);
  t.after(L.cleanup);
  L.loop();
  const first = L.fake.recordAt(0).argv;
  const retry = L.fake.recordAt(1).argv;
  assert.deepEqual(retry.slice(2, 4), ['--resume', SESSION_ID]);
  assert.match(retry[1], /node frozen\/check\.js/);
  assert.deepEqual(retry.slice(4, retry.indexOf('--max-budget-usd')), first.slice(2, first.indexOf('--max-budget-usd')));
  assert.equal(L.fake.recordAt(1).cwd, L.fake.recordAt(0).cwd);
});

test('[R9][E3] retries 0 ends the run retries-exhausted after the first failure, with no resume', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt()], { config: { retries: 0 } });
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'retries-exhausted');
  assert.equal(out.json.attempts, 1);
  assert.equal(L.fake.calls(), 1);
  assert.equal(ofType(L, 'gate-result').length, 1);
});

test('[R9][R13][E11][E15] every attempt failing differently uses 1 plus retries attempts, then stops', (t) => {
  const L = loopRepo([attempt({ write: WRONG(1) }), attempt({ write: WRONG(2) }), attempt({ write: WRONG(3) }), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'retries-exhausted');
  assert.equal(out.json.attempts, 3);
  assert.equal(L.fake.calls(), 3);
  assert.equal(ofType(L, 'gate-result').length, 3);
  assert.equal(wsGit(L, 'rev-list', '--count', `${L.runStart.snapshot}..HEAD`), '3');
  assert.equal(out.json.head, wsGit(L, 'rev-parse', 'HEAD'));
});

test('[R13][E20] a failed attempt whose session reported no id ends the run no-session, with no resume', (t) => {
  const noId = attempt({ write: WRONG() });
  noId.steps[0] = { print: [{ type: 'system', subtype: 'init', model: MODEL }] };
  const L = loopRepo([noId, attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'no-session');
  assert.equal(L.fake.calls(), 1);
});

test('[R9][E22] every gate-result carries the model of its own attempt, and a different model ends the run', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt()]);
  t.after(L.cleanup);
  L.loop();
  const models = ofType(L, 'session-end').map((e) => e.model);
  assert.deepEqual(ofType(L, 'gate-result').map((g) => g.model), models);
  const other = attempt();
  other.steps[0] = { print: [init('some-other-model')] };
  const M = loopRepo([attempt({ write: WRONG() }), other]);
  t.after(M.cleanup);
  const out = M.loop();
  assert.equal(out.json.result, 'session-error');
});

// ---- R10: the retry message ----

test('[R10][E12] the message names the attempt, each failed check with its command and output, and asks for a fix', () => {
  const text = msg(gateOf([{ reason: 'check-failed', id: 'C2', exit: 1, detail: 'AssertionError: expected 1 to equal 2' }]));
  assert.match(text, /attempt 1 of 3/i);
  assert.ok(text.includes('C2'));
  assert.ok(text.includes('node frozen/b.js --flag'));
  assert.match(text, /exit 1/);
  assert.ok(text.includes('AssertionError: expected 1 to equal 2'));
  assert.equal(text.includes('node frozen/a.js'), false, 'a passing check must not be listed');
  assert.match(text, /run the checks/i);
});

test('[R10][E13] out-of-scope and undeclared-deletion paths are listed', () => {
  const text = msg(gateOf([{ reason: 'out-of-scope', path: 'docs/notes.md' }, { reason: 'unlisted-deletion', path: 'src/old.js' }]));
  assert.ok(text.includes('docs/notes.md'));
  assert.ok(text.includes('src/old.js'));
  assert.match(text, /scope/i);
  assert.match(text, /delet/i);
});

test('[R10][E13] an over-budget diff gets the overage and the per-file counts', () => {
  const gate = gateOf([{ reason: 'over-review-budget', detail: '450 reviewable lines exceed the budget of 400' }], {
    reviewableLines: 450, budget: 400, perFile: [{ path: 'src/a.js', lines: 300 }, { path: 'src/b.js', lines: 150 }],
  });
  const text = msg(gate);
  for (const piece of ['450', '400', '50', 'src/a.js', '300', 'src/b.js', '150']) assert.ok(text.includes(piece), `missing ${piece}`);
});

test('[R10][E13] a weakening signal is listed with its path', () => {
  const text = msg(gateOf([{ reason: 'weakening', signal: 'skip-marker', path: 'test/a.test.js' }]));
  assert.ok(text.includes('skip-marker'));
  assert.ok(text.includes('test/a.test.js'));
});

test('[R10] a missing or empty decision log, and an empty diff, are named', () => {
  assert.match(msg(gateOf([{ reason: 'decision-log', problem: 'missing' }])), /decision log[^]*missing|missing[^]*decision log/i);
  assert.match(msg(gateOf([{ reason: 'decision-log', problem: 'empty' }])), /decision log[^]*empty|empty[^]*decision log/i);
  assert.match(msg(gateOf([{ reason: 'empty-diff' }])), /no changes|empty/i);
});

test('[R10] several failures are all listed, and an unknown reason is still shown', () => {
  const text = msg(gateOf([
    { reason: 'check-failed', id: 'C1', exit: 2, detail: 'boom' },
    { reason: 'out-of-scope', path: 'x/y.js' },
    { reason: 'something-new', detail: 'a future failure' },
  ]));
  for (const piece of ['C1', 'boom', 'x/y.js', 'something-new']) assert.ok(text.includes(piece), `missing ${piece}`);
});

// ---- R11: shared ceilings ----

test('[R11][E18] each resume is given the dollars left: the ceiling minus the cumulative cost so far', (t) => {
  const L = loopRepo([
    attempt({ write: WRONG(1), res: result({ total_cost_usd: 1.5 }) }),
    attempt({ write: WRONG(2), res: result({ total_cost_usd: 3 }) }),
    attempt({ write: GOOD, res: result({ total_cost_usd: 3.25 }) }),
  ]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.equal(budgetFlag(L.fake.recordAt(0).argv), 10);
  assert.ok(Math.abs(budgetFlag(L.fake.recordAt(1).argv) - 8.5) < 1e-6);
  assert.ok(Math.abs(budgetFlag(L.fake.recordAt(2).argv) - 7) < 1e-6);
});

test('[R11][E19] nothing left in dollars after a failed attempt ends the run budget-exhausted with no session', (t) => {
  const L = loopRepo([attempt({ write: WRONG(), res: result({ total_cost_usd: 12 }) }), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'budget-exhausted');
  assert.equal(L.fake.calls(), 1);
  assert.equal(ofType(L, 'gate-result').length, 1);
});

test('[R11] a retry is killed when the run\'s remaining wall-clock is spent', async (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), { steps: [{ print: [init()] }, { sleep: 60000 }] }]);
  t.after(L.cleanup);
  const started = Date.now();
  const out = await runLoop({ repo: L.repo.dir, spec: SPEC, promptFile: L.promptFile, config: L.configPath, ceilingMsOverride: 8000 });
  assert.equal(out.ok, true);
  assert.equal(out.event.result, 'timeout');
  assert.equal(out.event.attempts, 2);
  assert.ok(Date.now() - started < 25000, 'the retry was not bounded by the run\'s ceiling');
});

// ---- R12: no progress ----

test('[R12][E14] a retry with the same tree and the same failures stops the run no-progress', (t) => {
  const L = loopRepo([attempt({ write: WRONG(1) }), attempt({ write: {} }), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.result, 'no-progress');
  assert.equal(out.json.attempts, 2);
  assert.equal(L.fake.calls(), 2);
  assert.equal(ofType(L, 'gate-result').length, 2);
});

test('[R12][E15] the same tree with different failures is progress and the run continues', (t) => {
  const L = loopRepo([attempt({ write: WRONG(1), log: null }), attempt({ write: {}, log: 'now written' }), attempt({ write: {} })]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.equal(out.json.result, 'no-progress'); // attempt 3 repeats attempt 2; attempt 2 was progress
  assert.equal(out.json.attempts, 3);
  const reasons = ofType(L, 'gate-result').map((g) => g.failures.map((f) => f.reason).sort().join('+'));
  assert.deepEqual(reasons.slice(0, 2), ['check-failed+decision-log', 'check-failed']);
});

test('[R12][E15] a different tree with the same failure is progress and the run continues', (t) => {
  const L = loopRepo([attempt({ write: WRONG(1) }), attempt({ write: WRONG(2) }), attempt({ write: GOOD })]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.equal(ofType(L, 'run-end')[0].attempts, 3);
});

test('[R12] the comparison starts at the second attempt: one failure alone never stops the run', (t) => {
  const L = loopRepo([attempt({ write: WRONG(1) }), attempt()]);
  t.after(L.cleanup);
  const out = L.loop();
  assert.notEqual(out.json.result, 'no-progress');
  assert.equal(out.json.result, 'delivered');
});

// ---- R14: the meter across attempts ----

test('[R14][E21] rad meter during a retry shows the turns and tokens of both attempts', (t) => {
  const second = {
    steps: [
      { print: [init(), assistant({ input_tokens: 1, output_tokens: 7 })] },
      { sleep: 900 },
      { rad: ['meter'] },
      { write: GOOD },
      { log: 'fixed it' },
      { print: [result()] },
      { exit: 0 },
    ],
  };
  const L = loopRepo([attempt({ write: WRONG(), tokens: { output_tokens: 5, input_tokens: 2 } }), second]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  const call = L.fake.recordAt(1).radCalls[0];
  assert.equal(call.status, 0, call.stderr);
  assert.match(call.stdout, /^turns: 2$/m);
  assert.match(call.stdout, /^tokens: input 3, output 12, cache-write 0, cache-read 0$/m);
  const minutes = /^remaining: (\d+)m/m.exec(call.stdout);
  assert.ok(Number(minutes[1]) >= 88, call.stdout);
});
