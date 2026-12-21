// Check setup at launch/run: .rad/check-setup.json is read from the snapshot commit and run in the run workspace
// after it is created and before the model session starts. A fake claude stands in for the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attempt, loopRepo, types, ofType, WRONG, CHECK_JS, SPEC } from './helpers/loopfix.js';
import { appendEvent } from '../src/events.js';

const SETUP_PATH = '.rad/check-setup.json';
const setupFile = (value) => ({ [SETUP_PATH]: typeof value === 'string' ? value : JSON.stringify(value) });
const tmpFile = (L, name) => join(L.tmp, name);
const readTmp = (L, name) => readFileSync(tmpFile(L, name), 'utf8');
// Passes while $TMPDIR/allow exists. The fixture removes it after `start`, so setup passes at start and fails in the run.
const NEEDS_ALLOW = 'test -e $TMPDIR/allow || exit 5';

/** A started run whose snapshot holds `files`; `allow` exists while `start` runs so its executing lint sees a passing setup. */
function fixture(t, files, invocations = [attempt()]) {
  const L = loopRepo(invocations, {
    started: false,
    runRepoOpts: { files: { 'frozen/check.js': CHECK_JS, ...files }, specOpts: { checks: ['node frozen/check.js'] } },
  });
  t.after(L.cleanup);
  writeFileSync(tmpFile(L, 'allow'), '');
  assert.equal(L.approve().status, 0, 'fixture: approve');
  const s = L.start();
  assert.equal(s.status, 0, `fixture: start: ${s.stdout}${s.stderr}`);
  L.runId = s.json.runId;
  L.runStart = s.json;
  return L;
}

// The end gate also runs setup, in its own fresh checkout (rad-gate-*). These tests are about the run workspace,
// so their logging commands skip gate checkouts; the gate's own setup is covered by its own test below.
const wsOnly = (cmd) => `case "$(pwd -P)" in */rad-gate-*) ;; *) ${cmd};; esac`;

/** Forget everything the start-time setup left in the private TMPDIR, so only the run's own setup shows. */
function forget(L, ...names) {
  for (const name of names) rmSync(tmpFile(L, name), { force: true });
}

test('[R1][R2][E3] setup runs in the workspace before the session, with a scrubbed env and a throwaway HOME; exit zero lets the session start', (t) => {
  const setup = [
    wsOnly('pwd -P > $TMPDIR/cwd.log'),
    wsOnly('echo setup >> $TMPDIR/order.log'),
    wsOnly('if [ -z "$GH_TOKEN" ]; then echo scrubbed > $TMPDIR/env.log; fi'),
    wsOnly('case "$HOME" in */rad-home-*) echo throwaway > $TMPDIR/home.log;; esac'),
    'true',
  ];
  const L = fixture(t, setupFile(setup));
  forget(L, 'cwd.log', 'order.log', 'env.log', 'home.log');
  L.fake.setScenario({ invocations: [{ ...attempt(), checkLog: tmpFile(L, 'order.log') }] });
  const out = L.loop([], { env: { GH_TOKEN: 'tok' } });
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered');
  assert.equal(L.fake.record().logAtStart, 'setup\n', 'setup had not run before the session started');
  assert.equal(readTmp(L, 'order.log'), 'setup\n');
  assert.equal(realpathSync(readTmp(L, 'cwd.log').trim()), realpathSync(join(L.dir(), 'work')));
  assert.equal(readTmp(L, 'env.log'), 'scrubbed\n', 'a caller secret reached setup');
  assert.equal(readTmp(L, 'home.log'), 'throwaway\n', 'setup did not get a throwaway HOME');
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end', 'gate-result', 'run-end']);
});

test('[R1][R2] the setup comes from the snapshot commit, not from a later commit in the source repository', (t) => {
  const L = fixture(t, setupFile([wsOnly('echo setup >> $TMPDIR/order.log')]));
  forget(L, 'order.log');
  L.repo.write(SETUP_PATH, JSON.stringify(['exit 9']));
  L.repo.commit('later setup');
  const out = L.loop();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered');
  assert.equal(readTmp(L, 'order.log'), 'setup\n', 'the snapshot setup did not run');
});

test('[R3] a failing setup command ends the run setup-failed with no session, naming the command and exit status, and keeps the workspace', (t) => {
  const L = fixture(t, setupFile(['echo first >> $TMPDIR/s.log', NEEDS_ALLOW, 'echo third >> $TMPDIR/s.log']));
  forget(L, 'allow', 's.log');
  const out = L.loop();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-end');
  assert.equal(out.json.result, 'setup-failed');
  assert.ok(out.json.reason.includes(NEEDS_ALLOW), out.json.reason);
  assert.match(out.json.reason, /\b5\b/);
  assert.equal(readTmp(L, 's.log'), 'first\n', 'the command after the failure ran, or the one before did not');
  assert.equal(L.fake.calls(), 0, 'a session was launched');
  assert.deepEqual(types(L), ['approved', 'run-start', 'run-end']);
  assert.equal(ofType(L, 'run-end').length, 1);
  assert.ok(existsSync(join(L.dir(), 'work', '.git')), 'the workspace was not kept');
  assert.ok(existsSync(join(L.dir(), 'work', 'frozen', 'check.js')));
});

test('[R3] launch ends a run whose setup fails the same way: one run-end, no session-start, exit 1', (t) => {
  const L = fixture(t, setupFile([NEEDS_ALLOW]));
  forget(L, 'allow');
  const out = L.launch();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-end');
  assert.equal(out.json.result, 'setup-failed');
  assert.ok(out.json.reason.includes(NEEDS_ALLOW), out.json.reason);
  assert.match(out.json.reason, /\b5\b/);
  assert.equal(L.fake.calls(), 0);
  assert.deepEqual(types(L), ['approved', 'run-start', 'run-end']);
  assert.ok(existsSync(join(L.dir(), 'work', '.git')));
});

test('[R3] after a setup failure the run cannot be launched again as if nothing happened: no session-start was ever recorded', (t) => {
  const L = fixture(t, setupFile([NEEDS_ALLOW]));
  forget(L, 'allow');
  assert.equal(L.loop().status, 1);
  assert.equal(ofType(L, 'session-start').length, 0);
  assert.equal(ofType(L, 'session-end').length, 0);
  assert.equal(ofType(L, 'gate-result').length, 0);
});

test('[R4] setup runs once per run: a retry in the same session does not run it again', (t) => {
  const L = fixture(t, setupFile([wsOnly('echo x >> $TMPDIR/count.log')]), [attempt({ write: WRONG() }), attempt()]);
  forget(L, 'count.log');
  const out = L.loop();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered');
  assert.equal(out.json.attempts, 2);
  assert.equal(L.fake.calls(), 2);
  assert.equal(readTmp(L, 'count.log'), 'x\n', 'setup ran more or fewer than once');
});

test('[R1] the end gate of a run still runs setup in its own checkout, so a check that needs setup output can pass', (t) => {
  // `prepared` is gitignored, so the workspace's copy is never committed: the gate checkout has it only if the gate runs setup.
  const needsPrepared = "const fs = require('fs');\nprocess.exit(fs.existsSync('prepared') && fs.readFileSync('src/app.js', 'utf8') === 'hi\\n' ? 0 : 1);\n";
  const L = fixture(t, { ...setupFile(['touch prepared']), '.gitignore': 'prepared\n', 'frozen/check.js': needsPrepared });
  const out = L.loop();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered', 'the gate did not run setup in its checkout');
});

test('[R5][E1] an empty setup array launches exactly as today, and setup still ran for the one run that needs it', (t) => {
  const L = fixture(t, setupFile([]));
  const out = L.loop();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered');
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end', 'gate-result', 'run-end']);
});

test('[R5][E2] a repository without the setup file launches exactly as today', (t) => {
  const L = fixture(t, {});
  const out = L.loop();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'delivered');
  assert.deepEqual(types(L), ['approved', 'run-start', 'session-start', 'session-end', 'gate-result', 'run-end']);
  assert.equal(L.fake.calls(), 1);
});

test('[R6][E4] a setup file that is not an array of strings ends the run setup-failed naming the file, with no session', (t) => {
  for (const content of ['{"run":"true"}', '"true"', '["true", 1]', 'true']) {
    const L = loopRepo([attempt()], { started: false, runRepoOpts: { files: { 'frozen/check.js': CHECK_JS, ...setupFile(content) } } });
    t.after(L.cleanup);
    // `start` refuses an unusable setup, so record the run-start the way an older snapshot would have left it.
    const run = { type: 'run-start', runId: 'run-forged01', spec: SPEC, snapshot: L.repo.git('rev-parse', 'HEAD'), fingerprint: 'forged', size: 'small' };
    appendEvent(L.repo.dir, SPEC, run);
    L.runId = run.runId;
    const out = L.loop();
    assert.equal(out.status, 1, `${content}: ${out.stdout}${out.stderr}`);
    assert.equal(out.json.type, 'run-end', content);
    assert.equal(out.json.result, 'setup-failed', content);
    assert.ok(out.json.reason.includes(SETUP_PATH), out.json.reason);
    assert.equal(L.fake.calls(), 0, content);
    assert.deepEqual(types(L), ['run-start', 'run-end'], content);
    assert.ok(existsSync(join(L.dir(), 'work', '.git')), content);
  }
});
