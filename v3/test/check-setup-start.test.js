// Check setup at rad-run start's executing lint: .rad/check-setup.json is read from the snapshot commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runRepo, SPEC, GREEN_CHECK } from './helpers/runrepo.js';
import { logPath } from '../src/events.js';

const SETUP_PATH = '.rad/check-setup.json';
const setupFile = (value) => ({ [SETUP_PATH]: typeof value === 'string' ? value : JSON.stringify(value) });
// Green (so the start is refused) unless the setup has run; red once setup.marker exists.
const RED_AFTER_SETUP = { 'frozen/after.cjs': "process.exit(require('fs').existsSync('setup.marker') ? 1 : 0);\n" };
const AFTER_CHECK = { checks: ['node frozen/after.cjs'] };
const started = (r) => readFileSync(logPath(r.repo.dir, SPEC), 'utf8').includes('run-start');

function ready(t, opts) {
  const r = runRepo(opts);
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0, 'fixture: approve');
  return r;
}

test('[R1] setup runs before the executing lint, so a check that only turns red after setup lets the run start', (t) => {
  const r = ready(t, { files: { ...RED_AFTER_SETUP, ...setupFile(['touch setup.marker']) }, specOpts: AFTER_CHECK });
  const out = r.start();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-start');
  assert.equal(started(r), true);
});

test('[R1][E3] commands run in file order and a command that exits zero lets the next one run', (t) => {
  const log = (word) => `echo ${word} >> "$TMPDIR/order.log"`;
  const r = ready(t, { files: { ...RED_AFTER_SETUP, ...setupFile([log('one'), 'true', log('two'), 'touch setup.marker']) }, specOpts: AFTER_CHECK });
  const out = r.start();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(readFileSync(join(r.tmp, 'order.log'), 'utf8'), 'one\ntwo\n');
});

test('[R2] the setup file comes from the snapshot commit named by --ref, not a later commit', (t) => {
  const r = ready(t, { files: { ...RED_AFTER_SETUP, ...setupFile(['touch setup.marker']) }, specOpts: AFTER_CHECK });
  const old = r.repo.git('rev-parse', 'HEAD');
  r.repo.write(SETUP_PATH, JSON.stringify(['exit 9']));
  r.repo.commit('later setup');
  assert.equal(r.approve(['--ref', old]).status, 0, 'fixture: approve old');
  const out = r.start(['--ref', old]);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-start');
});

test('[R2] a setup file that exists only in a later commit is not run for an earlier snapshot', (t) => {
  const r = ready(t, { files: RED_AFTER_SETUP, specOpts: AFTER_CHECK });
  const old = r.repo.git('rev-parse', 'HEAD');
  r.repo.write(SETUP_PATH, JSON.stringify(['touch setup.marker']));
  r.repo.commit('later setup');
  assert.equal(r.approve(['--ref', old]).status, 0, 'fixture: approve old');
  const out = r.start(['--ref', old]);
  assert.equal(out.json.reason, 'exec-lint', 'without setup the check is green, as before');
});

test('[R3] setup gets the scrubbed environment and the same throwaway HOME as the checks', (t) => {
  const setup = [
    'if [ -z "$GH_TOKEN" ]; then touch env.ok; fi',
    'case "$HOME" in */rad-home-*) touch home.ok;; esac',
    'echo hi > "$HOME/from-setup"',
  ];
  const check = [
    "const fs = require('fs');",
    "const ok = fs.existsSync('env.ok') && fs.existsSync('home.ok') && fs.existsSync(process.env.HOME + '/from-setup');",
    'process.exit(ok ? 1 : 0);',
  ].join('\n');
  const r = ready(t, { files: { 'frozen/env.cjs': check, ...setupFile(setup) }, specOpts: { checks: ['node frozen/env.cjs'] } });
  const out = r.start([], { env: { GH_TOKEN: 'tok' } });
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-start');
});

test('[R4] a failing setup command refuses the start as setup-failed with the command and exit status', (t) => {
  const r = ready(t, {
    files: setupFile(['echo a >> "$TMPDIR/s.log"', 'exit 7', 'echo c >> "$TMPDIR/s.log"']), specOpts: { checks: [GREEN_CHECK] },
  });
  const out = r.start();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.reason, 'setup-failed', 'a green check is not reported as exec-lint');
  assert.ok(out.json.detail.includes('exit 7'), out.json.detail);
  assert.match(out.json.detail, /\b7\b/);
  assert.equal(readFileSync(join(r.tmp, 's.log'), 'utf8'), 'a\n', 'later commands did not run');
  assert.equal(started(r), false, 'no run-start was recorded');
});

test('[R4] a failing setup is reported as setup-failed, not exec-lint, when the check would be red', (t) => {
  const r = ready(t, { files: setupFile(['exit 2']) });
  const out = r.start();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'setup-failed');
  assert.equal(started(r), false);
});

test('[R5][E1] an empty array behaves as no setup', (t) => {
  const r = ready(t, { files: setupFile([]) });
  const out = r.start();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.type, 'run-start');
});

test('[R5][E2] no setup file behaves as before: a green check is exec-lint, never setup-failed', (t) => {
  const r = ready(t, { specOpts: { checks: [GREEN_CHECK] } });
  const out = r.start();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'exec-lint');
});

for (const [label, content] of [
  ['an object', '{"run":"touch ran.marker"}'],
  ['a string', '"touch ran.marker"'],
  ['an array holding a non-string', '["true", 1]'],
  ['text that is not JSON', 'touch ran.marker'],
]) {
  test(`[R6][E4] a setup file holding ${label} refuses the start as setup-failed, naming the file`, (t) => {
    const r = ready(t, { files: setupFile(content) });
    const out = r.start();
    assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
    assert.equal(out.json.reason, 'setup-failed');
    assert.ok(out.json.detail.includes(SETUP_PATH), out.json.detail);
    assert.equal(started(r), false);
    assert.equal(existsSync(join(r.tmp, 'ran.marker')), false);
  });
}
