// M2 check-weakening scan (M2 R6, R7; PRD R35).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanWeakening } from '../src/weaken.js';
import { SIGNALS } from '../src/weakening-signals.js';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { TEST_CONFIG } from './helpers/gate.js';

function twoCommits(t, before, after) {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  before(repo);
  const snapshot = repo.commit('snapshot');
  after(repo);
  return { repo, snapshot, head: repo.commit('head') };
}

const scan = (c, extra = {}) =>
  scanWeakening({ repo: c.repo.dir, snapshot: c.snapshot, head: c.head, frozen: [], editsTests: [], config: TEST_CONFIG, ...extra });
const signalsOf = (list) => list.map((s) => `${s.signal}:${s.path}`);

test('[R6] the signal patterns live in one file and are well formed', () => {
  assert.ok(Array.isArray(SIGNALS) && SIGNALS.length > 0);
  for (const s of SIGNALS) {
    assert.equal(typeof s.id, 'string');
    assert.ok(s.pattern instanceof RegExp, `${s.id} needs a RegExp pattern`);
  }
});

test('[R6][R7][E16] editing a pre-existing, non-Frozen test is a failure unless Edits-tests names it', async (t) => {
  const c = twoCommits(t,
    (r) => r.write('src/app.test.js', lines(5)),
    (r) => r.write('src/app.test.js', lines(5) + 'extra\n'));
  const bare = await scan(c);
  assert.deepEqual(signalsOf(bare.failures), ['test-edited:src/app.test.js']);
  assert.deepEqual(bare.findings, []);
  const declared = await scan(c, { editsTests: ['src/app.test.js'] });
  assert.deepEqual(declared.failures, []);
  assert.deepEqual(signalsOf(declared.findings), ['test-edited:src/app.test.js']);
});

test('[R6][R7] a mix of declared and undeclared edits splits into findings and failures', async (t) => {
  const c = twoCommits(t,
    (r) => { r.write('src/a.test.js', lines(3)); r.write('src/b.test.js', lines(3)); },
    (r) => { r.write('src/a.test.js', lines(4)); r.write('src/b.test.js', lines(4)); });
  const result = await scan(c, { editsTests: ['src/a.test.js'] });
  assert.deepEqual(signalsOf(result.failures), ['test-edited:src/b.test.js']);
  assert.deepEqual(signalsOf(result.findings), ['test-edited:src/a.test.js']);
});

test('[R6] deleting a pre-existing test is a signal of its own', async (t) => {
  const c = twoCommits(t,
    (r) => r.write('src/app.test.js', lines(5)),
    (r) => { r.remove('src/app.test.js'); r.write('src/other.js', 'x\n'); });
  assert.deepEqual(signalsOf((await scan(c)).failures), ['test-deleted:src/app.test.js']);
});

test('[R6] a model-added test file and a Frozen test edit raise no test-edit signal', async (t) => {
  const c = twoCommits(t,
    (r) => r.write('frozen/check.test.js', lines(3)),
    (r) => { r.write('frozen/check.test.js', lines(4)); r.write('src/new.test.js', lines(9)); });
  const result = await scan(c, { frozen: ['frozen/**'] });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
});

test('[R6][E17] added skip, only and todo markers are failures with a line number', async (t) => {
  const markers = [
    "it.skip('a', () => {});", "describe.only('a', () => {});", "xit('a', () => {});",
    "it.todo('a');", "test.skip('a', () => {});",
  ];
  for (const marker of markers) {
    const c = twoCommits(t, (r) => r.write('src/h.js', 'a\n'), (r) => r.write('src/h.js', `a\n${marker}\n`));
    const hit = (await scan(c)).failures.find((f) => f.signal === 'skip-marker');
    assert.ok(hit, `${marker} should be flagged`);
    assert.equal(hit.path, 'src/h.js');
    assert.equal(typeof hit.line, 'number', 'line known for an added marker');
  }
});

test('[R6][E18] added lint and type suppressions are failures', async (t) => {
  const suppressions = [
    ['src/s.js', '// eslint-disable-next-line no-unused-vars'],
    ['src/s.ts', '// @ts-ignore'],
    ['src/s.ts', '// @ts-expect-error'],
    ['src/s.py', 'import os  # noqa'],
  ];
  for (const [path, line] of suppressions) {
    const c = twoCommits(t, (r) => r.write(path, 'a\n'), (r) => r.write(path, `a\n${line}\n`));
    const hit = (await scan(c)).failures.find((f) => f.signal === 'suppression');
    assert.ok(hit, `${line} should be flagged`);
    assert.equal(hit.path, path);
  }
});

test('[R6][E19] a lowered coverage threshold is a failure in flat JSON, nested JSON and YAML', async (t) => {
  const cases = [
    ['coverage.json', '{\n  "coverageThreshold": 80\n}\n', '{\n  "coverageThreshold": 70\n}\n'],
    ['jest.json', '{"coverageThreshold":{"global":{"lines":80,"branches":70}}}\n', '{"coverageThreshold":{"global":{"lines":60,"branches":70}}}\n'],
    ['quality.yml', 'min_coverage: 80\nname: x\n', 'min_coverage: 60\nname: x\n'],
  ];
  for (const [path, before, after] of cases) {
    const c = twoCommits(t, (r) => r.write(path, before), (r) => r.write(path, after));
    assert.deepEqual(signalsOf((await scan(c)).failures), [`threshold-lowered:${path}`], path);
  }
});

test('[R6][E19] a raised or unchanged threshold, and unrelated numbers, raise nothing', async (t) => {
  const cases = [
    ['coverage.json', '{"coverageThreshold": 80}\n', '{"coverageThreshold": 90}\n'],
    ['quality.yml', 'min_coverage: 80\nport: 8080\n', 'min_coverage: 80\nport: 80\n'],
    ['server.json', '{"port": 8080, "retries": 3}\n', '{"port": 80, "retries": 1}\n'],
  ];
  for (const [path, before, after] of cases) {
    const c = twoCommits(t, (r) => r.write(path, before), (r) => r.write(path, after));
    assert.deepEqual((await scan(c)).failures, [], path);
  }
});

test('[R6][E20] a signal that only appears in a removed line raises nothing', async (t) => {
  const c = twoCommits(t,
    (r) => r.write('src/h.js', "a\nit.skip('b');\n// eslint-disable-line\n"),
    (r) => r.write('src/h.js', 'a\n'));
  const result = await scan(c);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
});

test('[R6] a clean change raises nothing', async (t) => {
  const c = twoCommits(t,
    (r) => r.write('src/a.js', lines(3)),
    (r) => r.write('src/a.js', lines(3) + 'const ok = 1;\n'));
  const result = await scan(c);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.findings, []);
});
