// M2 measurement and budget resolution (M2 R4, R5; PRD R32, R33).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewableLines } from '../src/measure.js';
import { resolveBudget } from '../src/budget.js';
import { loadGateConfig } from '../src/config.js';
import { makeRepo, makeTmp, lines } from './helpers/gitrepo.js';
import { TEST_CONFIG, DEFAULT_CONFIG_PATH } from './helpers/gate.js';

const measure = (repo, snapshot, head, extra = {}) =>
  reviewableLines({ repo: repo.dir, snapshot, head, frozen: [], specPath: null, config: TEST_CONFIG, ...extra });
const reasonOf = (result, path) => result.excluded.find((e) => e.path === path)?.reason;

function twoCommits(t, before, after) {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  before(repo);
  const snapshot = repo.commit('snapshot');
  after(repo);
  return { repo, snapshot, head: repo.commit('head') };
}

test('[R4][E8] a pure rename of a 500-line file counts zero lines', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/big.js', lines(500)),
    (r) => r.rename('src/big.js', 'src/big2.js'));
  assert.equal((await measure(repo, snapshot, head)).total, 0);
});

test('[R4][E9] a rename with three lines added counts three lines', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/big.js', lines(500)),
    (r) => { r.rename('src/big.js', 'src/big2.js'); r.write('src/big2.js', lines(500) + lines(3, 'extra')); });
  assert.equal((await measure(repo, snapshot, head)).total, 3);
});

test('[R4] added plus deleted lines are both counted', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/a.js', lines(10)),
    (r) => r.write('src/a.js', lines(10).replace('line 1\n', 'changed\n')));
  assert.equal((await measure(repo, snapshot, head)).total, 2);
});

test('[R4][E10] lockfile and generated paths are excluded and listed by reason', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/a.js', lines(2)),
    (r) => {
      r.write('package-lock.json', lines(1000, 'lock'));
      r.write('dist/bundle.js', lines(300, 'bundle'));
      r.write('src/a.js', lines(2) + lines(5, 'new'));
    });
  const result = await measure(repo, snapshot, head);
  assert.equal(result.total, 5);
  assert.equal(reasonOf(result, 'package-lock.json'), 'generated');
  assert.equal(reasonOf(result, 'dist/bundle.js'), 'generated');
});

test('[R4][E11] a wholly deleted 900-line file counts as one line', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/old.js', lines(900)),
    (r) => r.remove('src/old.js'));
  const result = await measure(repo, snapshot, head);
  assert.equal(result.total, 1);
  assert.deepEqual(result.perFile.find((f) => f.path === 'src/old.js'), { path: 'src/old.js', lines: 1 });
});

test('[R4][E12] a binary change counts as one line', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/logo.bin', Buffer.from([0, 1, 2, 0, 3, 0, 4])),
    (r) => r.write('src/logo.bin', Buffer.from([0, 9, 9, 0, 8, 0, 7, 0, 6])));
  assert.equal((await measure(repo, snapshot, head)).total, 1);
});

test('[R4] the spec file and Frozen paths are excluded and reported', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => { r.write('SPEC.md', lines(5)); r.write('frozen/ok.js', lines(5)); r.write('src/a.js', lines(1)); },
    (r) => {
      r.write('SPEC.md', lines(5) + lines(50, 'spec'));
      r.write('frozen/ok.js', lines(5) + lines(40, 'frozen'));
      r.write('src/a.js', lines(1) + lines(7, 'impl'));
    });
  const result = await measure(repo, snapshot, head, { specPath: 'SPEC.md', frozen: ['frozen/**'] });
  assert.equal(result.total, 7);
  assert.equal(reasonOf(result, 'SPEC.md'), 'spec');
  assert.equal(reasonOf(result, 'frozen/ok.js'), 'frozen');
});

test('[R4][E13] a model-added test file is excluded but an edit to a pre-existing test counts', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/old.test.js', lines(10)),
    (r) => {
      r.write('src/old.test.js', lines(10) + lines(4, 'more'));
      r.write('src/new.test.js', lines(200, 'case'));
    });
  const result = await measure(repo, snapshot, head);
  assert.equal(result.total, 4);
  assert.equal(reasonOf(result, 'src/new.test.js'), 'new-test');
  assert.equal(reasonOf(result, 'src/old.test.js'), undefined);
});

test('[R4] per-file counts add up to the total and name every counted file', async (t) => {
  const { repo, snapshot, head } = twoCommits(t,
    (r) => r.write('src/a.js', lines(3)),
    (r) => { r.write('src/a.js', lines(3) + lines(4, 'x')); r.write('src/b.js', lines(6)); });
  const result = await measure(repo, snapshot, head);
  assert.equal(result.perFile.reduce((n, f) => n + f.lines, 0), result.total);
  assert.deepEqual(result.perFile.map((f) => f.path).sort(), ['src/a.js', 'src/b.js']);
  assert.equal(result.total, 10);
});

test('[R5] resolveBudget returns the size default, or the spec value when given', () => {
  assert.equal(resolveBudget({ size: 'normal', value: undefined, config: TEST_CONFIG }), 400);
  assert.equal(resolveBudget({ size: 'small', value: undefined, config: TEST_CONFIG }), 100);
  assert.equal(resolveBudget({ size: 'normal', value: 'default', config: TEST_CONFIG }), 400);
  assert.equal(resolveBudget({ size: 'normal', value: '250', config: TEST_CONFIG }), 250);
  assert.equal(resolveBudget({ size: 'small', value: '40', config: TEST_CONFIG }), 40);
});

test('[R5] the shipped gate.config.json loads and carries the provisional defaults', async () => {
  const config = await loadGateConfig(DEFAULT_CONFIG_PATH);
  assert.deepEqual(config.reviewBudget, { small: 100, normal: 400, hardCap: 1000 });
  assert.ok(Array.isArray(config.generatedPaths) && config.generatedPaths.length > 0);
  assert.ok(Array.isArray(config.testPaths) && config.testPaths.length > 0);
  assert.ok(config.generatedPaths.some((p) => /package-lock\.json/.test(p)), 'lockfiles are generated paths');
});

function configFile(content) {
  const path = join(makeTmp('rad-m2-badcfg-'), 'gate.config.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}

test('[R5][E15] a missing, unparsable or incomplete config is an error', async () => {
  const good = { ...TEST_CONFIG, reviewBudget: { ...TEST_CONFIG.reviewBudget } };
  const cases = {
    missing: join(makeTmp('rad-m2-nocfg-'), 'absent.json'),
    unparsable: configFile('{ not json'),
    'no reviewBudget': configFile({ generatedPaths: good.generatedPaths, testPaths: good.testPaths }),
    'no hardCap': configFile({ ...good, reviewBudget: { small: 100, normal: 400 } }),
    'string budget': configFile({ ...good, reviewBudget: { small: '100', normal: 400, hardCap: 1000 } }),
    'no generatedPaths': configFile({ reviewBudget: good.reviewBudget, testPaths: good.testPaths }),
    'zero budget': configFile({ ...good, reviewBudget: { small: 0, normal: 400, hardCap: 1000 } }),
  };
  for (const [name, path] of Object.entries(cases)) {
    await assert.rejects(async () => loadGateConfig(path), `${name} should be rejected`);
  }
});

test('[R5][E34] generatedPaths or testPaths that are not arrays are an error', async () => {
  await assert.rejects(async () => loadGateConfig(configFile({ ...TEST_CONFIG, generatedPaths: 'dist/**' })));
  await assert.rejects(async () => loadGateConfig(configFile({ ...TEST_CONFIG, testPaths: { glob: '**/*.test.js' } })));
  await assert.rejects(async () => loadGateConfig(configFile({ ...TEST_CONFIG, generatedPaths: [1, 2] })));
});
