// rad-run draft runs the executing lint on a completed draft's workspace and reports checks that already pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { draftRepo, session, question, specBody, SLUG_PATH, FROZEN_FILE, result } from './helpers/draftfix.js';

const MARKER = 'ran.marker';
const PASSES = /check C(\d+) passes pre-change; a check must fail before the change/;
const GREEN = `require('fs').writeFileSync('${MARKER}', '1');\nprocess.exit(0);\n`;
const RED = 'process.exit(1);\n';

/** Files a scripted session writes: the spec with the given checks, plus the given frozen files. */
const writes = (checks, files, specOpts = {}) => ({ [SLUG_PATH]: specBody({ checks, ...specOpts }), ...files });
const workOf = (D, out) => join(D.draftDir(out.json.draftId), 'work');
const reported = (out) => out.json.lint.filter((p) => PASSES.test(p.message));

test('[R1] a check that already passes in the workspace is reported in the draft result with the start message', (t) => {
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/green.cjs'], { 'frozen/green.cjs': GREEN }) })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'drafted');
  assert.equal(out.json.lint.length, 1);
  const [problem] = out.json.lint;
  assert.match(problem.message, /^check C1 passes pre-change; a check must fail before the change/);
  assert.equal(problem.rule, 'R6');
  assert.equal(typeof problem.line, 'number');
  assert.ok(existsSync(join(D.dir, SLUG_PATH)), 'the drafted files are still copied');
  assert.ok(existsSync(join(D.dir, 'frozen/green.cjs')));
});

test('[R1] when every check fails the lint list is empty and the exit is zero', (t) => {
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/red.cjs'], { 'frozen/red.cjs': RED }) })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.deepEqual(out.json.lint, []);
});

test('[R1] only the passing check is named when one passes and one fails', (t) => {
  const files = { 'frozen/red.cjs': RED, 'frozen/green.cjs': GREEN };
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/red.cjs', 'node frozen/green.cjs'], files) })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.lint.length, 1);
  assert.match(out.json.lint[0].message, /check C2 passes pre-change/);
});

test('[R1][E2] a check naming a file the session never wrote fails, so it is not reported', (t) => {
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/absent.cjs'], {}) })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.deepEqual(out.json.lint, []);
});

test('[R1] a draft completed by answering a question is linted the same way', (t) => {
  const D = draftRepo({ invocations: [question(), session({ write: writes(['node frozen/green.cjs'], { 'frozen/green.cjs': GREEN }) })] });
  t.after(D.cleanup);
  const asked = D.idea();
  assert.equal(asked.json.status, 'question');
  const out = D.answer(asked.json.draftId);
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'drafted');
  assert.equal(reported(out).length, 1);
});

test('[R2] the checks run in the draft workspace: HEAD plus the drafted files, not the repository, after the session', (t) => {
  const probe = [
    "const fs = require('fs');",
    "const ok = fs.existsSync('docs/guide.md') && fs.existsSync('" + SLUG_PATH + "') && !fs.existsSync('reports/secret.md');",
    `if (ok) fs.writeFileSync('${MARKER}', '1');`,
    'process.exit(ok ? 0 : 1);',
  ].join('\n');
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/probe.cjs'], { 'frozen/probe.cjs': probe }) })] });
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea();
  assert.equal(out.json.lint.length, 1, `${out.stdout}${out.stderr}`);
  assert.equal(reported(out).length, 1);
  assert.ok(existsSync(join(workOf(D, out), MARKER)), 'the check ran with the workspace as its cwd');
  assert.equal(existsSync(join(D.dir, MARKER)), false, 'the check did not run in the repository');
  assert.equal(D.fake.calls(), 1);
  const after = D.state();
  assert.equal(after.head, before.head);
  assert.equal(after.index, before.index);
  assert.equal(after.log, before.log);
});

test('[R3] the checks get the scrubbed environment: no tokens, a throwaway HOME', (t) => {
  const probe = [
    "const path = require('path');",
    "const e = process.env;",
    "const scrubbed = e.GH_TOKEN === undefined && e.GITHUB_TOKEN === undefined && e.SSH_AUTH_SOCK === undefined",
    "  && typeof e.HOME === 'string' && path.basename(e.HOME).startsWith('rad-home-');",
    'process.exit(scrubbed ? 0 : 1);',
  ].join('\n');
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/env.cjs'], { 'frozen/env.cjs': probe }) })] });
  t.after(D.cleanup);
  const out = D.idea(undefined, [], { env: { GH_TOKEN: 'tok', GITHUB_TOKEN: 'tok2', SSH_AUTH_SOCK: '/sock' } });
  assert.equal(reported(out).length, 1, `${out.stdout}${out.stderr}`);
});

test('[R4][E3] a spec with no checks fails the static lint, so the executing lint is skipped', (t) => {
  const D = draftRepo({ invocations: [session({ write: { [SLUG_PATH]: specBody({ checks: [] }), 'frozen/green.cjs': GREEN } })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.ok(out.json.lint.length > 0);
  assert.equal(reported(out).length, 0);
});

test('[R4] when the static lint fails, no check is run and nothing but static problems is listed', (t) => {
  const write = writes(['node frozen/green.cjs'], { 'frozen/green.cjs': GREEN }, { citeRule: 'R9' });
  const D = draftRepo({ invocations: [session({ write })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.ok(out.json.lint.length > 0);
  assert.equal(reported(out).length, 0);
  assert.equal(existsSync(join(workOf(D, out), MARKER)), false, 'the check must not have run');
});

test('[R5] a draft that did not complete runs no check and reports no executing-lint problem', (t) => {
  const res = result({ subtype: 'error_max_budget_usd', is_error: true, result: 'budget' });
  const write = writes(['node frozen/green.cjs'], { 'frozen/green.cjs': GREEN });
  const D = draftRepo({ invocations: [session({ write, res, exit: 1 })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.json.status, 'over-budget');
  assert.deepEqual(out.json.lint, []);
  assert.equal(existsSync(join(workOf(D, out), MARKER)), false, 'the check must not have run');
});

test('[R5][E1] a session that only asks a question runs no check and carries no lint list', (t) => {
  const D = draftRepo({ invocations: [question()] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'question');
  assert.equal(out.json.lint, undefined);
  assert.equal(existsSync(join(workOf(D, out), MARKER)), false);
});

test('[R6] the drafting session keeps exactly its four tools and runs once', (t) => {
  const D = draftRepo({ invocations: [session({ write: writes(['node frozen/green.cjs'], { 'frozen/green.cjs': GREEN }) })] });
  t.after(D.cleanup);
  D.idea();
  const { argv } = D.fake.record();
  assert.equal(argv[argv.indexOf('--tools') + 1], 'Read,Glob,Grep,Write');
  assert.equal(argv[argv.indexOf('--allowedTools') + 1], 'Read,Glob,Grep,Write');
  assert.equal(D.fake.calls(), 1);
});
