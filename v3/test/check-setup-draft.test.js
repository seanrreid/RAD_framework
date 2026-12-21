// Check setup at the draft-time executing lint: .rad/check-setup.json is read from the repository's HEAD commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftRepo, session, specBody, SLUG_PATH } from './helpers/draftfix.js';

const SETUP_PATH = '.rad/check-setup.json';
const PASSES = /check C(\d+) passes pre-change; a check must fail before the change/;
const NEEDS = "process.exit(require('fs').existsSync('setup.marker') ? 0 : 1);\n";
const writes = (checks, files) => ({ [SLUG_PATH]: specBody({ checks }), ...files });
const setupFailed = (out) => out.json.lint.filter((p) => p.rule === 'setup-failed');
const reported = (out) => out.json.lint.filter((p) => PASSES.test(p.message));

/** A draft repo whose HEAD commit carries the setup file (only that file is committed). */
function repoWithSetup(t, content, invocations) {
  const D = draftRepo({ invocations });
  t.after(D.cleanup);
  if (content !== undefined) {
    D.repo.write(SETUP_PATH, typeof content === 'string' ? content : JSON.stringify(content));
    D.repo.git('add', SETUP_PATH);
    D.repo.git('commit', '-q', '-m', 'check setup');
  }
  return D;
}
const needsSession = () => session({ write: writes(['node frozen/needs.cjs'], { 'frozen/needs.cjs': NEEDS }) });

test('[R1] setup runs in the draft workspace before the checks, so a check that needs it is reported as passing', (t) => {
  const D = repoWithSetup(t, ['touch setup.marker'], [needsSession()]);
  const out = D.idea();
  assert.equal(out.json.status, 'drafted', `${out.stdout}${out.stderr}`);
  assert.equal(reported(out).length, 1, `${out.stdout}`);
  assert.equal(setupFailed(out).length, 0);
});

test('[R1][E3] commands run in file order and a command that exits zero lets the next one and the checks run', (t) => {
  const log = (word) => `echo ${word} >> "$TMPDIR/order.log"`;
  const D = repoWithSetup(t, [log('one'), 'true', log('two'), 'touch setup.marker'], [needsSession()]);
  const out = D.idea();
  assert.equal(readFileSync(join(D.tmp, 'order.log'), 'utf8'), 'one\ntwo\n');
  assert.equal(reported(out).length, 1, `${out.stdout}`);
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
  const D = repoWithSetup(t, setup, [session({ write: writes(['node frozen/env.cjs'], { 'frozen/env.cjs': check }) })]);
  const out = D.idea(undefined, [], { env: { GH_TOKEN: 'tok' } });
  assert.equal(reported(out).length, 1, `${out.stdout}${out.stderr}`);
});

test('[R4] a failing setup command is reported as setup-failed with the command and exit status, and no check runs', (t) => {
  const check = "require('fs').writeFileSync('ran.marker', '1');\nprocess.exit(0);\n";
  const D = repoWithSetup(t, ['echo a >> "$TMPDIR/s.log"', 'exit 7', 'echo c >> "$TMPDIR/s.log"'], [
    session({ write: writes(['node frozen/marker.cjs'], { 'frozen/marker.cjs': check }) }),
  ]);
  const out = D.idea();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'drafted');
  const [problem, ...more] = setupFailed(out);
  assert.ok(problem, `no setup-failed in ${out.stdout}`);
  assert.equal(more.length, 0);
  assert.ok(problem.message.includes('exit 7'), problem.message);
  assert.match(problem.message, /\b7\b/);
  assert.equal(reported(out).length, 0, 'no check is counted green');
  assert.equal(readFileSync(join(D.tmp, 's.log'), 'utf8'), 'a\n', 'later commands did not run');
  assert.equal(existsSync(join(D.draftDir(out.json.draftId), 'work', 'ran.marker')), false, 'no check ran');
});

test('[R5][E1] an empty array behaves as no setup: a passing check is reported as before', (t) => {
  const D = repoWithSetup(t, [], [session({ write: writes(['node frozen/ok.cjs'], { 'frozen/ok.cjs': 'process.exit(0);\n' }) })]);
  const out = D.idea();
  assert.equal(reported(out).length, 1, `${out.stdout}${out.stderr}`);
  assert.equal(setupFailed(out).length, 0);
});

test('[R5][E2] no setup file behaves as before: a check needing setup fails and the lint list is empty', (t) => {
  const D = repoWithSetup(t, undefined, [needsSession()]);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.deepEqual(out.json.lint, []);
});

for (const [label, content] of [
  ['an object', '{"run":"touch ran.marker"}'],
  ['a string', '"touch ran.marker"'],
  ['an array holding a non-string', '["true", 1]'],
  ['text that is not JSON', 'touch ran.marker'],
]) {
  test(`[R6][E4] a setup file holding ${label} is setup-failed, naming the file, with no check run`, (t) => {
    const D = repoWithSetup(t, content, [session({ write: writes(['node frozen/ok.cjs'], { 'frozen/ok.cjs': 'process.exit(0);\n' }) })]);
    const out = D.idea();
    assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
    const [problem] = setupFailed(out);
    assert.ok(problem, `no setup-failed in ${out.stdout}`);
    assert.ok(problem.message.includes(SETUP_PATH), problem.message);
    assert.equal(reported(out).length, 0);
  });
}
