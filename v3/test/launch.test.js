// M4a launch command (M4a R4, R5, R8, R11, R12, R13, R14). A fake claude stands in for the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, realpathSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchRepo, init, assistant, result, GOOD_STREAM, MODEL, SPEC, writeRunConfig, expectedPrompt } from './helpers/launchrepo.js';
import { readEvents, logPath } from '../src/events.js';
import { buildSessionArgs } from '../src/session.js';
import { launch, runDir } from '../src/launch.js';

const types = (L) => readEvents(L.repo.dir, SPEC).map((e) => e.type);
const lastEvent = (L) => readEvents(L.repo.dir, SPEC).at(-1);
const wsGit = (L, ...args) => execFileSync('git', args, { cwd: join(runDir(L.repo.dir, L.runId, L.runsRoot), 'work'), encoding: 'utf8' }).trim();
const streamText = (events) => events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); }
  return fn();
}

// ---- R4: preconditions ----

test('[R4][E1] an empty or whitespace-only prompt file exits 2 before any event or workspace', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  for (const body of ['', '  \n\t\n']) {
    writeFileSync(L.promptFile, body);
    const out = L.launch();
    assert.equal(out.status, 2, out.stdout);
    assert.equal(typeof out.json?.error, 'string');
  }
  assert.equal(L.fake.calls(), 0);
  assert.deepEqual(types(L), ['approved', 'run-start']);
  assert.equal(existsSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'work')), false);
});

test('[R4] a missing --prompt-file argument or an unreadable file exits 2', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.run(['launch', '--spec', SPEC, '--config', L.configPath]).status, 2);
  assert.equal(L.run(['launch', '--spec', SPEC, '--config', L.configPath, '--prompt-file', '/nonexistent/prompt']).status, 2);
  assert.equal(L.fake.calls(), 0);
});

test('[R4][E2] no run-start for the spec is refused no-run', (t) => {
  const L = launchRepo({ started: false });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'no-run');
  assert.equal(L.fake.calls(), 0);
});

test('[R4][E2] an unknown --run id is refused no-run', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const out = L.launch(['--run', 'run-doesnotexist']);
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'no-run');
  assert.equal(L.fake.calls(), 0);
});

test('[R4] --run names a specific earlier run, not the latest', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const second = L.start();
  assert.equal(second.status, 0);
  const out = L.launch(['--run', L.runId]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.runId, L.runId);
  assert.equal(existsSync(join(runDir(L.repo.dir, second.json.runId, L.runsRoot), 'work')), false);
});

test('[R4][E3] a config with a key missing exits 2 and writes nothing', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const bad = writeRunConfig(L.fake.path, { model: '' });
  const out = L.run(['launch', '--spec', SPEC, '--prompt-file', L.promptFile, '--config', bad]);
  assert.equal(out.status, 2, out.stdout);
  assert.deepEqual(types(L), ['approved', 'run-start']);
  assert.equal(L.fake.calls(), 0);
});

test('[R4][E26] a claudePath that is not executable exits 2 and writes nothing', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const bad = writeRunConfig('/nonexistent/bin/claude');
  const out = L.run(['launch', '--spec', SPEC, '--prompt-file', L.promptFile, '--config', bad]);
  assert.equal(out.status, 2, out.stdout);
  assert.deepEqual(types(L), ['approved', 'run-start']);
});

test('[R4][E9] a second launch for the same run is refused already-launched and starts nothing', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const again = L.launch();
  assert.equal(again.status, 1, again.stderr);
  assert.equal(again.json.reason, 'already-launched');
  assert.equal(L.fake.calls(), 1);
  assert.equal(types(L).filter((x) => x === 'session-start').length, 1);
});

// ---- R5: workspace ----

test('[R5][E10] the workspace is a clone at the snapshot on rad/<runId>, with no remote and a clean tree', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  assert.equal(wsGit(L, 'rev-parse', 'HEAD'), L.runStart.snapshot);
  assert.equal(wsGit(L, 'branch', '--show-current'), `rad/${L.runId}`);
  assert.equal(wsGit(L, 'remote'), '');
  assert.equal(wsGit(L, 'status', '--porcelain'), '');
  assert.ok(existsSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'work', 'frozen', 'red.js')));
  assert.equal(realpathSync(L.fake.record().cwd), realpathSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'work')));
});

test('[R5][E10] the run directory is under runsRoot and no part of its path is a .git directory', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const dir = runDir(L.repo.dir, L.runId, L.runsRoot);
  assert.ok(dir.startsWith(L.runsRoot), `${dir} is not under ${L.runsRoot}`);
  assert.equal(dir.split('/').includes('.git'), false);
  assert.ok(existsSync(join(dir, 'work', '.git')), 'the workspace is a repository of its own');
  assert.equal(existsSync(join(L.repo.dir, '.git', 'rad-v3', 'runs')), false);
});

test('[R5][E25] the source repository is unchanged by a launch, whatever the outcome', (t) => {
  for (const scenario of [{ lines: GOOD_STREAM }, { lines: [init()], exit: 3 }]) {
    const L = launchRepo({ scenario });
    t.after(L.cleanup);
    const before = L.repo.state();
    L.launch();
    assert.deepEqual(L.repo.state(), before);
    assert.equal(L.repo.git('branch', '--list', 'rad/*'), '');
    assert.equal(L.repo.git('status', '--porcelain'), '');
  }
});

test('[R5] changes the session makes land in the workspace, not in the source repository', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  L.launch();
  writeFileSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'work', 'src', 'app.js'), 'edited by the session\n');
  assert.equal(readFileSync(join(L.repo.dir, 'src', 'app.js'), 'utf8').includes('edited'), false);
});

// ---- R6 / R7: what the session is given ----

test('[R6][E11] the session gets the built command line, the workspace as cwd, and a closed stdin', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`); // the fake exits 99 if stdin never reaches EOF
  assert.deepEqual(L.fake.record().argv, buildSessionArgs({ model: MODEL, prompt: expectedPrompt(L), usd: 10, timeOnly: false }));
});

test('[R7][E12] the session sees HOME, USER and PATH, and none of the caller secrets', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const secrets = { GH_TOKEN: 'a', GITHUB_TOKEN: 'b', SSH_AUTH_SOCK: '/s', ANTHROPIC_API_KEY: 'c', AWS_SECRET_ACCESS_KEY: 'd', MY_PRIVATE_VAR: 'e' };
  assert.equal(L.launch([], { env: secrets }).status, 0);
  const env = L.fake.record().env;
  for (const key of Object.keys(secrets)) assert.equal(key in env, false, `${key} leaked to the session`);
  assert.equal(env.HOME, process.env.HOME);
  assert.ok(env.PATH);
  assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(env.GIT_SSH_COMMAND, 'false');
  assert.ok(realpathSync(env.GH_CONFIG_DIR).startsWith(realpathSync(runDir(L.repo.dir, L.runId, L.runsRoot))));
  assert.deepEqual(readdirSync(env.GH_CONFIG_DIR), []);
});

test('[R14][E24] timeOnly leaves out the dollar ceiling and records enforcement time-only', (t) => {
  const L = launchRepo({ config: { timeOnly: true } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  assert.ok(!L.fake.record().argv.includes('--max-budget-usd'));
  const start = readEvents(L.repo.dir, SPEC).find((e) => e.type === 'session-start');
  assert.equal(start.enforcement, 'time-only');
});

// ---- R8: events ----

test('[R8][E13] session-start records the run, adapter, model, ceilings and enforcement, before the session runs', (t) => {
  const L = launchRepo({ scenario: { lines: GOOD_STREAM } });
  t.after(L.cleanup);
  L.fake.setScenario({ lines: GOOD_STREAM, checkLog: logPath(L.repo.dir, SPEC) });
  assert.equal(L.launch().status, 0);
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end']);
  const start = readEvents(L.repo.dir, SPEC)[2];
  assert.equal(start.runId, L.runId);
  assert.equal(start.adapter, 'claude');
  assert.equal(start.model, MODEL);
  assert.deepEqual(start.ceilings, { usd: 10, minutes: 90 });
  assert.equal(start.enforcement, 'native');
  const seen = L.fake.record().logAtStart;
  assert.ok(seen.includes('"session-start"'), 'session-start was not written before the session started');
  assert.ok(!seen.includes('"session-end"'));
});

test('[R8][E13] a held log lock exits 2 and starts nothing', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const lock = `${logPath(L.repo.dir, SPEC)}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, 'held');
  const out = L.launch();
  assert.equal(out.status, 2, out.stdout);
  assert.equal(L.fake.calls(), 0);
});

test('[R8][E23] a session-end event exists after every kind of outcome', (t) => {
  const cases = {
    completed: { lines: GOOD_STREAM },
    'over-budget': { lines: [init(), assistant(), result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.5 })], exit: 1 },
    'session-error': { lines: [init(), assistant(), result({ is_error: true, result: 'Not logged in' })], exit: 1 },
    'no-result': { lines: [init(), assistant()], exit: 3 },
  };
  for (const [outcome, scenario] of Object.entries(cases)) {
    const L = launchRepo({ scenario });
    t.after(L.cleanup);
    L.launch();
    assert.equal(lastEvent(L).type, 'session-end', outcome);
    assert.equal(lastEvent(L).outcome, outcome);
  }
});

// ---- R9 / R10 / R12 / R13: results ----

test('[R9][E15] the raw stream is saved unmodified, junk lines included', (t) => {
  const events = ['not json', init(), assistant({ output_tokens: 1 }), '', result()];
  const L = launchRepo({ scenario: { lines: events } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  assert.equal(readFileSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'stream.jsonl'), 'utf8'), streamText(events));
});

test('[R12][R13][E16] a completed session prints its session-end event and exits 0', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 0, out.stderr);
  const e = out.json;
  assert.equal(e.type, 'session-end');
  assert.equal(e.runId, L.runId);
  assert.equal(e.outcome, 'completed');
  assert.equal(e.model, MODEL);
  assert.equal(e.turns, 2);
  assert.deepEqual(e.tokens, { input: 5, output: 20, cacheCreation: 100, cacheRead: 50 });
  assert.equal(e.costUsd, 0.0123);
  assert.equal(typeof e.durationMs, 'number');
  assert.equal(e.exitCode, 0);
  assert.equal(e.subtype, 'success');
  assert.equal(typeof e.message, 'string');
  assert.deepEqual(readEvents(L.repo.dir, SPEC).at(-1).outcome, 'completed');
});

test('[R10][R13][E17] an over-budget session exits 1 with its cost recorded', (t) => {
  const stream = [init(), assistant(), result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.43 })];
  const L = launchRepo({ scenario: { lines: stream, exit: 1 } });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.outcome, 'over-budget');
  assert.equal(out.json.costUsd, 0.43);
});

test('[R10][R13][E18] an auth failure exits 1 as session-error and keeps the reason', (t) => {
  const stream = [init(), assistant(), result({ is_error: true, result: 'Failed to authenticate: Not logged in', total_cost_usd: 0 })];
  const L = launchRepo({ scenario: { lines: stream, exit: 1 } });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.outcome, 'session-error');
  assert.match(out.json.message, /Not logged in/);
});

test('[R10][R12][E19] a session that exits without a result is no-result, with a null cost and its exit code', (t) => {
  const L = launchRepo({ scenario: { lines: [init(), assistant()], exit: 3 } });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.outcome, 'no-result');
  assert.equal(out.json.costUsd, null);
  assert.equal(out.json.exitCode, 3);
});

test('[R10][E20] a session on a different model than configured is session-error', (t) => {
  const stream = [init('some-other-model'), assistant(), result()];
  const L = launchRepo({ scenario: { lines: stream } });
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.outcome, 'session-error');
});

test('[R13] launch prints one JSON object, runs no gate and delivers nothing', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  const out = L.launch();
  assert.equal(out.stdout.trim().split('\n').length > 0, true);
  assert.ok(out.json && typeof out.json === 'object');
  assert.equal(types(L).includes('gate-result'), false);
});

test('[R13] usage errors and an unknown flag exit 2 with a JSON error', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  for (const args of [['launch'], ['launch', '--spec', SPEC, '--prompt-file', L.promptFile, '--nope'], ['launch', '--spec', SPEC, '--run']]) {
    const out = L.run(args);
    assert.equal(out.status, 2, JSON.stringify(args));
    assert.equal(typeof out.json?.error, 'string');
  }
});

// ---- R11: the wall-clock ceiling ----

test('[R11][E21] a session past the ceiling is killed with its child processes and ends timeout', async (t) => {
  const L = launchRepo({ scenario: { child: true, steps: [{ print: [init()] }, { waitForChild: true }, { sleep: 60000 }] } });
  t.after(L.cleanup);
  const started = Date.now();
  const out = await launch({ repo: L.repo.dir, spec: SPEC, promptFile: L.promptFile, config: L.configPath, ceilingMsOverride: 600 });
  assert.equal(out.ok, true);
  assert.equal(out.event.outcome, 'timeout');
  assert.ok(Date.now() - started < 8000, 'the launch did not stop at the ceiling');
  const pid = await waitFor(() => L.fake.childPid());
  assert.ok(pid, 'the fake never started its child');
  assert.equal(await waitFor(() => !alive(pid)), true, 'the child process survived the timeout');
  assert.equal(lastEvent(L).outcome, 'timeout');
});

test('[R8][E23] a timeout also leaves a session-end event', async (t) => {
  const L = launchRepo({ scenario: { lines: [init()], sleepMs: 60000 } });
  t.after(L.cleanup);
  await launch({ repo: L.repo.dir, spec: SPEC, promptFile: L.promptFile, config: L.configPath, ceilingMsOverride: 400 });
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end']);
});

test('[R11][E22] a session that exits at once leaves no timer or child behind', async (t) => {
  const L = launchRepo({ scenario: { lines: GOOD_STREAM, child: false } });
  t.after(L.cleanup);
  const started = Date.now();
  const out = L.launch(); // a leftover 90-minute timer would keep the process alive and hang here
  assert.equal(out.status, 0, out.stderr);
  assert.ok(Date.now() - started < 30000);
  assert.equal(statSync(join(runDir(L.repo.dir, L.runId, L.runsRoot), 'stream.jsonl')).isFile(), true);
});
