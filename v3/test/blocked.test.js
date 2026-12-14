// M4b blocked exit, report and decision log (M4b R6-R11; PRD R30, R38).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchRepo, init, assistant, result, GOOD_STREAM, SPEC, expectedPrompt, PROMPT } from './helpers/launchrepo.js';
import { runRad } from './helpers/radbin.js';
import { makeTmp, makeRepo } from './helpers/gitrepo.js';
import { readEvents, appendEvent } from '../src/events.js';
import { classify, summarizeStream } from '../src/session.js';
import { decisionLogProblem, decisionLogPath } from '../src/decision-log.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENV_BASE = { PATH: process.env.PATH };
const types = (L) => readEvents(L.repo.dir, SPEC).map((e) => e.type);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); }
  return fn();
}
const blockedScenario = (reason = ['cannot', 'proceed'], extra = {}) => ({
  child: true,
  steps: [{ print: [init(), assistant({ output_tokens: 3 })] }, { waitForChild: true }, { sleep: 300 }, { rad: ['blocked', ...reason] }, { sleep: 60000 }],
  ...extra,
});

// ---- R6: the rad blocked command ----

test('[R6][E1] rad blocked with no reason, a blank reason, or no RAD_RUN_DIR exits 2 and writes nothing', () => {
  const dir = makeTmp('rad-m4b-run-');
  for (const args of [['blocked'], ['blocked', '   '], ['blocked', '', ' ']]) {
    const out = runRad(args, { ...ENV_BASE, RAD_RUN_DIR: dir });
    assert.equal(out.status, 2, JSON.stringify(args));
    assert.ok(out.stderr.length > 0);
  }
  assert.equal(runRad(['blocked', 'a reason'], ENV_BASE).status, 2);
  assert.equal(existsSync(join(dir, 'blocked.json')), false);
});

test('[R6] rad blocked writes the reason (words joined) and the time, prints a confirmation and exits 0', () => {
  const dir = makeTmp('rad-m4b-run-');
  const out = runRad(['blocked', 'the', 'spec', 'is', 'infeasible'], { ...ENV_BASE, RAD_RUN_DIR: dir });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.trim().length > 0);
  const file = JSON.parse(readFileSync(join(dir, 'blocked.json'), 'utf8'));
  assert.equal(file.reason, 'the spec is infeasible');
  assert.equal(new Date(file.at).toISOString(), file.at);
});

test('[R6][E16] a second rad blocked leaves the first reason in place and exits 0', () => {
  const dir = makeTmp('rad-m4b-run-');
  assert.equal(runRad(['blocked', 'first reason'], { ...ENV_BASE, RAD_RUN_DIR: dir }).status, 0);
  assert.equal(runRad(['blocked', 'second reason'], { ...ENV_BASE, RAD_RUN_DIR: dir }).status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, 'blocked.json'), 'utf8')).reason, 'first reason');
});

// ---- R7: the launcher ends the run ----

test('[R7][E15][E21] a blocked session is killed with its child, and the events and exit code say so', async (t) => {
  const L = launchRepo({ scenario: blockedScenario() });
  t.after(L.cleanup);
  const started = Date.now();
  const out = L.launch();
  assert.ok(Date.now() - started < 15000, 'the launcher did not stop at the blocked exit');
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.type, 'session-end');
  assert.equal(out.json.outcome, 'blocked');
  assert.equal(out.json.reason, 'cannot proceed');
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'blocked', 'session-end']);
  const blocked = readEvents(L.repo.dir, SPEC).find((e) => e.type === 'blocked');
  assert.equal(blocked.runId, L.runId);
  assert.equal(blocked.reason, 'cannot proceed');
  const pid = await waitFor(() => L.fake.childPid());
  assert.ok(pid, 'the fake never started its child');
  assert.equal(await waitFor(() => !alive(pid)), true, 'the child process survived the blocked exit');
});

test('[R7] the workspace and branch are kept and the source repository is unchanged', (t) => {
  const L = launchRepo({ scenario: blockedScenario() });
  t.after(L.cleanup);
  const before = L.repo.state();
  L.launch();
  assert.deepEqual(L.repo.state(), before);
  assert.ok(existsSync(join(L.dir(), 'work', '.git')));
  const branch = execFileSync('git', ['branch', '--show-current'], { cwd: join(L.dir(), 'work'), encoding: 'utf8' }).trim();
  assert.equal(branch, `rad/${L.runId}`);
});

test('[R7][E17] blocked wins over a timeout, an over-budget result, an error result and a missing result', () => {
  const summaries = {
    timeout: summarizeStream([]),
    overBudget: summarizeStream([JSON.stringify(init()), JSON.stringify(result({ subtype: 'error_max_budget_usd', is_error: true }))]),
    error: summarizeStream([JSON.stringify(init()), JSON.stringify(result({ is_error: true, result: 'boom' }))]),
    none: summarizeStream([JSON.stringify(init())]),
    good: summarizeStream(GOOD_STREAM.map((e) => JSON.stringify(e))),
  };
  for (const [name, summary] of Object.entries(summaries)) {
    const c = classify({ summary, exitCode: 1, timedOut: name === 'timeout', model: 'test-model', blocked: 'why not' });
    assert.equal(c.outcome, 'blocked', name);
    assert.match(c.message, /why not/);
  }
  assert.notEqual(classify({ summary: summaries.good, exitCode: 0, timedOut: false, model: 'test-model', blocked: null }).outcome, 'blocked');
});

test('[R7][E17] a session that errored and then called rad blocked still ends blocked', (t) => {
  const steps = [
    { print: [init(), assistant(), result({ is_error: true, result: 'boom' })] },
    { rad: ['blocked', 'giving up'] },
    { sleep: 60000 },
  ];
  const L = launchRepo({ scenario: { steps } });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.outcome, 'blocked');
  assert.equal(out.json.reason, 'giving up');
});

// ---- R8: the report ----

test('[R8][E18] report.json after a completed session holds the run, outcome, cost, tokens and paths', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const report = JSON.parse(readFileSync(join(L.dir(), 'report.json'), 'utf8'));
  assert.equal(report.runId, L.runId);
  assert.equal(report.outcome, 'completed');
  assert.equal(typeof report.message, 'string');
  assert.equal(report.reason, null);
  assert.equal(report.costUsd, 0.0123);
  assert.deepEqual(report.tokens, { input: 5, output: 20, cacheCreation: 100, cacheRead: 50 });
  assert.equal(typeof report.durationMs, 'number');
  assert.equal(report.branch, `rad/${L.runId}`);
  assert.equal(report.workspace, join(L.dir(), 'work'));
  assert.deepEqual(report.decisionLog, { path: join(L.dir(), 'decision-log.md'), bytes: 0 });
});

test('[R8][E18][E21] report.json after a blocked session carries the reason, and the decision log size', (t) => {
  const scenario = blockedScenario(['cannot', 'proceed'], {});
  scenario.steps.splice(1, 0, { log: 'chose X over Y' });
  const L = launchRepo({ scenario });
  t.after(L.cleanup);
  L.launch();
  const report = JSON.parse(readFileSync(join(L.dir(), 'report.json'), 'utf8'));
  assert.equal(report.outcome, 'blocked');
  assert.equal(report.reason, 'cannot proceed');
  assert.equal(report.decisionLog.bytes, Buffer.byteLength('chose X over Y'));
  const end = readEvents(L.repo.dir, SPEC).at(-1);
  assert.equal(end.reason, 'cannot proceed');
});

// ---- R9: the decision log ----

test('[R9][E19] the decision log helper judges missing, empty, whitespace-only and non-empty files', () => {
  const dir = makeTmp('rad-m4b-log-');
  const path = decisionLogPath(dir);
  assert.equal(path, join(dir, 'decision-log.md'));
  assert.equal(decisionLogProblem(path), 'missing');
  writeFileSync(path, '');
  assert.equal(decisionLogProblem(path), 'empty');
  writeFileSync(path, ' \n\t\n ');
  assert.equal(decisionLogProblem(path), 'empty');
  writeFileSync(path, 'chose the simpler parser; ruled out a regex');
  assert.equal(decisionLogProblem(path), null);
  mkdirSync(join(dir, 'sub'));
  assert.equal(decisionLogProblem(join(dir, 'sub')), 'missing');
});

test('[R9][E20] the session is given a decision log path outside the workspace and outside any .git', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const log = join(L.dir(), 'decision-log.md');
  assert.ok(L.fake.record().argv[1].includes(log), 'the prompt does not name the decision log');
  assert.equal(log.startsWith(join(L.dir(), 'work')), false);
  assert.equal(log.split('/').includes('.git'), false);
  assert.equal(L.fake.record().argv[1], expectedPrompt(L, PROMPT));
});

test('[R9] a decision log the session writes is on disk, and the launcher does not touch it', (t) => {
  const L = launchRepo({ scenario: { steps: [{ print: GOOD_STREAM }, { log: 'a decision' }, { exit: 0 }] } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const log = join(L.dir(), 'decision-log.md');
  assert.equal(readFileSync(log, 'utf8'), 'a decision');
  assert.equal(statSync(log).isFile(), true);
});

// ---- R10 / R11 ----

test('[R10][E23] the event log accepts a blocked event and still rejects an unknown type', () => {
  const repo = makeRepo();
  try {
    repo.write('a', 'a\n').commit('init');
    const e = appendEvent(repo.dir, SPEC, { type: 'blocked', runId: 'r', reason: 'why' });
    assert.equal(e.type, 'blocked');
    assert.equal(readEvents(repo.dir, SPEC).length, 1);
    assert.throws(() => appendEvent(repo.dir, SPEC, { type: 'bogus' }));
  } finally {
    repo.cleanup();
  }
});

test('[R11][E22] v3/bin/rad is committed mode 100755', () => {
  const out = execFileSync('git', ['ls-files', '-s', 'v3/bin/rad'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.match(out, /^100755 /, `got: ${out.trim() || '(not tracked)'}`);
});
