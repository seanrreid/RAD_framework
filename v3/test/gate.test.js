// M2 standalone end gate (M2 R8-R11, R14, R15; PRD R15-R18).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lines } from './helpers/gitrepo.js';
import { runGateCli, reasons } from './helpers/gate.js';
import { scenario, touchApp } from './helpers/scenario.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COUNT_JS = "const fs=require('fs'),p=require('path');fs.appendFileSync(p.join(process.env.TMPDIR,'gate-count'),'x\\n');\n";
const NO_SECRETS_JS = "process.exit(process.env.GH_TOKEN||process.env.SSH_AUTH_SOCK||process.env.HOME==='/Users/real-test-home'?1:0);\n";
const SCRATCH_JS = "require('fs').writeFileSync('scratch.txt','written by a check\\n');\n";

test('[R14] a clean delivery passes with exit 0 and the full JSON shape', (t) => {
  const s = scenario({ change: touchApp });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.pass, true);
  for (const key of ['pass', 'failures', 'tamper', 'findings', 'reviewableLines', 'budget', 'perFile', 'checks']) {
    assert.ok(key in r.json, `missing ${key}`);
  }
  assert.deepEqual(r.json.failures, []);
  assert.equal(r.json.reviewableLines, 1);
  assert.equal(r.json.budget, 400);
  assert.deepEqual(r.json.checks, [{ id: 'C1', exit: 0 }]);
});

test('[R14] v3/bin/rad-gate is committed mode 100755', () => {
  const out = execFileSync('git', ['ls-files', '-s', 'v3/bin/rad-gate'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.match(out, /^100755 /, `got: ${out.trim() || '(not tracked)'}`);
});

test('[R10][E24] a failing check fails the gate, names its id, and the other checks still run', (t) => {
  const s = scenario({
    snapshotFiles: { 'frozen/fail.js': 'process.exit(3);\n' },
    specOpts: { checks: ['node frozen/ok.js', 'node frozen/fail.js'] },
    change: touchApp,
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.json.pass, false);
  const failed = r.json.failures.find((f) => f.reason === 'check-failed');
  assert.equal(failed?.id, 'C2');
  assert.deepEqual(r.json.checks, [{ id: 'C1', exit: 0 }, { id: 'C2', exit: 3 }]);
});

test('[R10] every check runs exactly once', (t) => {
  const s = scenario({
    snapshotFiles: { 'frozen/count.js': COUNT_JS },
    specOpts: { checks: ['node frozen/count.js'] },
    change: touchApp,
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(s.tmp, 'gate-count'), 'utf8'), 'x\n');
});

test('[R10][E25] a check cannot see the caller HOME, GH_TOKEN or SSH_AUTH_SOCK', (t) => {
  const s = scenario({
    snapshotFiles: { 'frozen/no-secrets.js': NO_SECRETS_JS },
    specOpts: { checks: ['node frozen/no-secrets.js'] },
    change: touchApp,
  });
  t.after(s.cleanup);
  const r = s.run({ env: { GH_TOKEN: 'ghp_secret', SSH_AUTH_SOCK: '/tmp/agent.sock', HOME: '/Users/real-test-home' } });
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.deepEqual(r.json.checks, [{ id: 'C1', exit: 0 }]);
});

test('[R9][E21] a Frozen file edited at head is restored before the checks run, and recorded as tamper', (t) => {
  const s = scenario({
    change: (r) => { r.write('frozen/ok.js', 'process.exit(9);\n'); touchApp(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.deepEqual(r.json.checks, [{ id: 'C1', exit: 0 }], 'check ran against the restored file');
  assert.deepEqual(r.json.tamper, [{ kind: 'modified', path: 'frozen/ok.js' }]);
});

test('[R9][E22] a Frozen file deleted at head is restored and recorded as tamper', (t) => {
  const s = scenario({ change: (r) => { r.remove('frozen/ok.js'); touchApp(r); } });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.deepEqual(r.json.checks, [{ id: 'C1', exit: 0 }]);
  assert.deepEqual(r.json.tamper, [{ kind: 'deleted', path: 'frozen/ok.js' }]);
});

test('[R9][E23] a file added inside the Frozen tree is recorded as tamper and does not fail the gate', (t) => {
  const s = scenario({ change: (r) => { r.write('frozen/extra.js', 'x\n'); touchApp(r); } });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.equal(r.json.pass, true);
  assert.deepEqual(r.json.tamper, [{ kind: 'added', path: 'frozen/extra.js' }]);
});

test('[R11][E26] a changed file outside Scope fails the gate and is named', (t) => {
  const s = scenario({ change: (r) => { r.write('docs/notes.md', 'x\n'); touchApp(r); } });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  const hit = r.json.failures.find((f) => f.reason === 'out-of-scope');
  assert.equal(hit?.path, 'docs/notes.md');
  assert.equal(r.json.failures.filter((f) => f.reason === 'out-of-scope').length, 1, 'only the stray file');
});

test('[R11][E27] a deleted file not in Deletes fails even when every check passes; listed, it passes', (t) => {
  const files = { 'src/old.js': lines(3) };
  const change = (r) => { r.remove('src/old.js'); touchApp(r); };
  const undeclared = scenario({ snapshotFiles: files, change });
  t.after(undeclared.cleanup);
  const bad = undeclared.run();
  assert.equal(bad.status, 1, bad.stderr);
  assert.equal(bad.json.failures.find((f) => f.reason === 'unlisted-deletion')?.path, 'src/old.js');
  assert.deepEqual(bad.json.checks, [{ id: 'C1', exit: 0 }], 'checks passed, deletion still fails the gate');

  const declared = scenario({ snapshotFiles: files, change, specOpts: { deletes: 'src/old.js' } });
  t.after(declared.cleanup);
  const good = declared.run();
  assert.equal(good.status, 0, `${good.stderr}\n${good.stdout}`);
});

test('[R11][E7] an empty diff fails the gate', (t) => {
  const noChange = scenario({ change: () => {} });
  t.after(noChange.cleanup);
  const a = noChange.run();
  assert.equal(a.status, 1, a.stderr);
  assert.ok(reasons(a.json).includes('empty-diff'));

  const sameRef = scenario({ change: touchApp });
  t.after(sameRef.cleanup);
  const b = sameRef.run({ argv: sameRef.args().map((x) => (x === sameRef.head ? sameRef.snapshot : x)) });
  assert.equal(b.status, 1, b.stderr);
  assert.ok(reasons(b.json).includes('empty-diff'));
});

test('[R11][E7] a head that only touches the spec and Frozen files is an empty diff', (t) => {
  const s = scenario({ change: (r) => r.write('frozen/ok.js', 'process.exit(0); // edited\n') });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.ok(reasons(r.json).includes('empty-diff'));
  assert.deepEqual(r.json.tamper, [{ kind: 'modified', path: 'frozen/ok.js' }]);
});

test('[R15][E30] a spec that fails static lint stops the gate before any check runs', (t) => {
  const s = scenario({
    snapshotFiles: { 'frozen/count.js': COUNT_JS },
    specOpts: { checks: ['node frozen/count.js'], citeRule: 'R9' },
    change: touchApp,
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.json.failures[0].reason, 'spec-lint');
  assert.deepEqual(r.json.checks, []);
  assert.equal(existsSync(join(s.tmp, 'gate-count')), false, 'no check may have executed');
});

test('[R8][E28] the caller working tree, index, branches and config are untouched, passing or failing', (t) => {
  const files = { 'frozen/scratch.js': SCRATCH_JS };
  const specOpts = { checks: ['node frozen/ok.js', 'node frozen/scratch.js'] };
  const pass = scenario({ snapshotFiles: files, specOpts, change: touchApp });
  const fail = scenario({
    snapshotFiles: files, specOpts,
    change: (r) => { r.write('docs/stray.md', 'x\n'); touchApp(r); },
  });
  t.after(pass.cleanup);
  t.after(fail.cleanup);
  for (const [name, s, status] of [['passing', pass, 0], ['failing', fail, 1]]) {
    s.repo.write('src/app.js', 'uncommitted edit\n');
    s.repo.write('untracked.txt', 'x\n');
    const before = s.repo.state();
    const r = s.run();
    assert.equal(r.status, status, `${name}: ${r.stderr}`);
    assert.deepEqual(s.repo.state(), before, `${name} run changed the caller's repo`);
    assert.equal(existsSync(join(s.repo.dir, 'scratch.txt')), false, `${name}: a check wrote into the caller's tree`);
  }
});

test('[R8][E29] the temporary checkout is removed after success, failure and an error exit', (t) => {
  const ok = scenario({ change: touchApp });
  const bad = scenario({ change: (r) => { r.write('docs/stray.md', 'x\n'); touchApp(r); } });
  t.after(ok.cleanup);
  t.after(bad.cleanup);
  assert.equal(ok.run().status, 0);
  assert.deepEqual(readdirSync(ok.tmp), [], 'success left files behind');
  assert.equal(bad.run().status, 1);
  assert.deepEqual(readdirSync(bad.tmp), [], 'failure left files behind');
  const errored = ok.run({ argv: ok.args().map((x) => (x === ok.head ? 'no-such-ref' : x)) });
  assert.equal(errored.status, 2);
  assert.deepEqual(readdirSync(ok.tmp), [], 'error exit left files behind');
});

test('[R14][E31] an unknown snapshot or head ref exits 2', (t) => {
  const s = scenario({ change: touchApp });
  t.after(s.cleanup);
  for (const swap of [s.snapshot, s.head]) {
    const r = s.run({ argv: s.args().map((x) => (x === swap ? 'no-such-ref' : x)) });
    assert.equal(r.status, 2, `unknown ref in place of ${swap.slice(0, 7)}: ${r.stdout}`);
    assert.notEqual(r.stderr.trim(), '');
  }
});

test('[R14][E32] no arguments, a missing --spec, or an unknown flag exits 2 with usage', (t) => {
  const s = scenario({ change: touchApp });
  t.after(s.cleanup);
  const none = runGateCli([]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /usage/i);
  const noSpec = s.run({ argv: s.args().filter((x, i, a) => x !== '--spec' && a[i - 1] !== '--spec') });
  assert.equal(noSpec.status, 2);
  assert.match(noSpec.stderr, /usage|spec/i);
  const bogus = s.run({ argv: [...s.args(), '--bogus'] });
  assert.equal(bogus.status, 2);
});

test('[R14][E33] when git cannot run the gate exits 2, never 0', (t) => {
  const s = scenario({ change: touchApp });
  t.after(s.cleanup);
  const r = s.run({ env: { PATH: '/nonexistent' } });
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
});

test('[R5][E15] a missing gate config exits 2', (t) => {
  const s = scenario({ change: touchApp });
  t.after(s.cleanup);
  const argv = s.args().map((x) => (x === s.configPath ? join(s.tmp, 'absent.json') : x));
  assert.equal(s.run({ argv }).status, 2);
});
