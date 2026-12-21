// Check setup at the end gate: .rad/check-setup.json is read from the snapshot commit and run before any check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenario, touchApp } from './helpers/scenario.js';
import { reasons } from './helpers/gate.js';

const SETUP_PATH = '.rad/check-setup.json';
const setupFile = (value) => ({ [SETUP_PATH]: typeof value === 'string' ? value : JSON.stringify(value) });
const NEEDS_MARKER = "process.exit(require('fs').existsSync('setup.marker') ? 0 : 1);\n";
const NEEDS = { 'frozen/needs.cjs': NEEDS_MARKER };
const NEEDS_CHECK = ['node frozen/needs.cjs'];
const setupFailure = (out) => (out.json?.failures ?? []).find((f) => f.reason === 'setup-failed');

test('[R1] setup commands run in the checkout before a check, so a check that needs their output passes', (t) => {
  const s = scenario({ snapshotFiles: { ...NEEDS, ...setupFile(['touch setup.marker']) }, specOpts: { checks: NEEDS_CHECK }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.pass, true);
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0]);
});

test('[R1][E3] commands run in file order; a command that exits zero lets the next one and the checks run', (t) => {
  const log = (word) => `echo ${word} >> "$TMPDIR/order.log"`;
  const check = [
    "const fs = require('fs');",
    "const text = fs.readFileSync(process.env.TMPDIR + '/order.log', 'utf8');",
    "process.exit(text === 'one\\ntwo\\n' ? 0 : 1);",
  ].join('\n');
  const s = scenario({
    snapshotFiles: { 'frozen/order.cjs': check, ...setupFile([log('one'), 'true', log('two')]) },
    specOpts: { checks: ['node frozen/order.cjs'] }, change: touchApp,
  });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(readFileSync(join(s.tmp, 'order.log'), 'utf8'), 'one\ntwo\n');
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0]);
});

test('[R2] a head that rewrites the setup file does not change the setup that runs', (t) => {
  const s = scenario({
    snapshotFiles: { ...NEEDS, ...setupFile(['touch setup.marker']) }, specOpts: { checks: NEEDS_CHECK },
    change: (repo) => { touchApp(repo); repo.write(SETUP_PATH, JSON.stringify(['exit 5'])); },
  });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(setupFailure(out), undefined, `${out.stdout}`);
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0], 'the snapshot setup ran and the check saw its result');
});

test('[R2] a setup file added by the head is never run', (t) => {
  const s = scenario({
    specOpts: { checks: ['node frozen/ok.js'] },
    change: (repo) => { touchApp(repo); repo.write(SETUP_PATH, JSON.stringify(['touch "$TMPDIR/head-setup-ran"'])); },
  });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(existsSync(join(s.tmp, 'head-setup-ran')), false);
  assert.equal(setupFailure(out), undefined);
});

test('[R2] a head that deletes the setup file does not remove the snapshot setup', (t) => {
  const s = scenario({
    snapshotFiles: { ...NEEDS, ...setupFile(['touch setup.marker']) }, specOpts: { checks: NEEDS_CHECK },
    change: (repo) => { touchApp(repo); repo.remove(SETUP_PATH); },
  });
  t.after(s.cleanup);
  const out = s.run();
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0]);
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
    'process.exit(ok ? 0 : 1);',
  ].join('\n');
  const s = scenario({ snapshotFiles: { 'frozen/env.cjs': check, ...setupFile(setup) }, specOpts: { checks: ['node frozen/env.cjs'] }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run({ env: { GH_TOKEN: 'tok' } });
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0], `${out.stdout}${out.stderr}`);
});

test('[R4] a failing setup command stops setup, runs no check and reports setup-failed with the command and exit status', (t) => {
  const checks = ['node frozen/red.js', 'node frozen/marker.cjs'];
  const files = {
    'frozen/red.js': 'process.exit(1);\n',
    'frozen/marker.cjs': "require('fs').writeFileSync(process.env.TMPDIR + '/check-ran', '1');\n",
    ...setupFile(['echo a >> "$TMPDIR/s.log"', 'exit 7', 'echo c >> "$TMPDIR/s.log"']),
  };
  const s = scenario({ snapshotFiles: files, specOpts: { checks }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.pass, false);
  const failure = setupFailure(out);
  assert.ok(failure, `no setup-failed in ${out.stdout}`);
  assert.equal(failure.command, 'exit 7');
  assert.equal(failure.exit, 7);
  assert.equal(readFileSync(join(s.tmp, 's.log'), 'utf8'), 'a\n', 'later commands did not run');
  assert.equal(existsSync(join(s.tmp, 'check-ran')), false, 'no check ran');
  assert.deepEqual(out.json.checks, []);
  assert.equal(reasons(out.json).includes('check-failed'), false, 'no check is counted red');
});

test('[R4] a failing setup is never reported as a passing gate even when every check would be green', (t) => {
  const s = scenario({ snapshotFiles: setupFile(['exit 3']), specOpts: { checks: ['node frozen/ok.js'] }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 1);
  assert.equal(out.json.pass, false);
  assert.equal(setupFailure(out)?.exit, 3);
  assert.deepEqual(out.json.checks, []);
});

test('[R5][E1] an empty array behaves as no setup: checks run and the gate can pass', (t) => {
  const s = scenario({ snapshotFiles: setupFile([]), specOpts: { checks: ['node frozen/ok.js'] }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(setupFailure(out), undefined);
  assert.deepEqual(out.json.checks.map((c) => c.exit), [0]);
});

test('[R5][E2] no setup file behaves as before: a red check is check-failed, never setup-failed', (t) => {
  const s = scenario({ snapshotFiles: { 'frozen/red.js': 'process.exit(1);\n' }, specOpts: { checks: ['node frozen/red.js'] }, change: touchApp });
  t.after(s.cleanup);
  const out = s.run();
  assert.equal(out.status, 1);
  assert.ok(reasons(out.json).includes('check-failed'));
  assert.equal(setupFailure(out), undefined);
});

for (const [label, content] of [
  ['an object', '{"run":"touch ran.marker"}'],
  ['a string', '"touch ran.marker"'],
  ['an array holding a non-string', '["true", 1]'],
  ['text that is not JSON', 'touch ran.marker'],
]) {
  test(`[R6][E4] a setup file holding ${label} is setup-failed, naming the file, with no command and no check run`, (t) => {
    const check = "require('fs').writeFileSync(process.env.TMPDIR + '/check-ran', '1');\n";
    const s = scenario({ snapshotFiles: { 'frozen/marker.cjs': check, ...setupFile(content) }, specOpts: { checks: ['node frozen/marker.cjs'] }, change: touchApp });
    t.after(s.cleanup);
    const out = s.run();
    assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
    const failure = setupFailure(out);
    assert.ok(failure, `no setup-failed in ${out.stdout}`);
    assert.ok(JSON.stringify(failure).includes(SETUP_PATH));
    assert.deepEqual(out.json.checks, []);
    assert.equal(existsSync(join(s.tmp, 'check-ran')), false);
  });
}
