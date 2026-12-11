// The review budget and the weakening scan, applied by the gate (M2 R12, R13; PRD R33-R35).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lines } from './helpers/gitrepo.js';
import { reasons } from './helpers/gate.js';
import { scenario, touchApp } from './helpers/scenario.js';

const addFile = (n) => (repo) => repo.write('src/n.js', lines(n));
const weakening = (json) => json.failures.filter((f) => f.reason === 'weakening');

test('[R12][E14] reviewable lines exactly at the spec budget pass', (t) => {
  const s = scenario({ specOpts: { reviewBudget: '10' }, change: addFile(10) });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.equal(r.json.reviewableLines, 10);
  assert.equal(r.json.budget, 10);
});

test('[R12][E14] one line over the budget fails with over-review-budget and per-file counts', (t) => {
  const s = scenario({ specOpts: { reviewBudget: '10' }, change: addFile(11) });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.ok(reasons(r.json).includes('over-review-budget'));
  assert.equal(r.json.reviewableLines, 11);
  assert.equal(r.json.budget, 10);
  assert.ok(r.json.perFile.some((f) => f.path === 'src/n.js' && f.lines === 11), JSON.stringify(r.json.perFile));
});

test('[R12] with no Review budget the normal default from config applies (400 passes, 401 fails)', (t) => {
  const at = scenario({ change: addFile(400) });
  const over = scenario({ change: addFile(401) });
  t.after(at.cleanup);
  t.after(over.cleanup);
  const ok = at.run();
  assert.equal(ok.status, 0, `${ok.stderr}\n${ok.stdout}`);
  assert.equal(ok.json.budget, 400);
  const bad = over.run();
  assert.equal(bad.status, 1, bad.stderr);
  assert.ok(reasons(bad.json).includes('over-review-budget'));
  assert.equal(bad.json.budget, 400);
});

test('[R12] the defaults come from the config file, not constants in the gate', (t) => {
  const s = scenario({
    config: { reviewBudget: { small: 100, normal: 50, hardCap: 1000 } },
    change: addFile(51),
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.json.budget, 50);
  assert.ok(reasons(r.json).includes('over-review-budget'));
});

test('[R12][E13] a model-added test file does not count toward the budget', (t) => {
  const s = scenario({
    specOpts: { reviewBudget: '10' },
    change: (r) => { r.write('src/new.test.js', lines(600, 'case')); touchApp(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.equal(r.json.reviewableLines, 1);
});

test('[R12] deleting a large file costs one line against the budget', (t) => {
  const s = scenario({
    snapshotFiles: { 'src/old.js': lines(900) },
    specOpts: { deletes: 'src/old.js', reviewBudget: '10' },
    change: (r) => { r.remove('src/old.js'); touchApp(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.equal(r.json.reviewableLines, 2);
});

test('[R13] editing a pre-existing test fails the gate with a weakening failure', (t) => {
  const s = scenario({
    snapshotFiles: { 'src/app.test.js': lines(5) },
    change: (r) => { r.write('src/app.test.js', lines(5) + 'x\n'); touchApp(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(
    weakening(r.json).map((f) => [f.signal, f.path]),
    [['test-edited', 'src/app.test.js']],
  );
});

test('[R13] the same edit passes when Edits-tests names it, and is reported as a finding', (t) => {
  const s = scenario({
    snapshotFiles: { 'src/app.test.js': lines(5) },
    specOpts: { editsTests: 'src/app.test.js' },
    change: (r) => { r.write('src/app.test.js', lines(5) + 'x\n'); touchApp(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  assert.deepEqual(weakening(r.json), []);
  assert.ok(r.json.findings.some((f) => f.signal === 'test-edited' && f.path === 'src/app.test.js'));
});

test('[R13] an added skip marker in source fails the gate', (t) => {
  const s = scenario({ change: (r) => r.write('src/app.js', lines(3) + "it.skip('x', () => {});\n") });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.ok(weakening(r.json).some((f) => f.signal === 'skip-marker' && f.path === 'src/app.js'));
});

test('[R12][R13] a change that is over budget and weakens a test reports both reasons', (t) => {
  const s = scenario({
    snapshotFiles: { 'src/app.test.js': lines(5) },
    specOpts: { reviewBudget: '10' },
    change: (r) => { r.write('src/app.test.js', lines(5) + 'x\n'); addFile(20)(r); },
  });
  t.after(s.cleanup);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.ok(reasons(r.json).includes('over-review-budget'));
  assert.ok(reasons(r.json).includes('weakening'));
});
