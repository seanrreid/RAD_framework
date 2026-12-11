// `rad-gate budget <range>`: read-only reviewable-lines backtest (M2 R16; PRD Q12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, lines } from './helpers/gitrepo.js';
import { runGateCli, writeConfig } from './helpers/gate.js';
import { scenario } from './helpers/scenario.js';

const backtest = (repo, range, extra = []) =>
  runGateCli(['budget', range, '--repo', repo.dir, '--config', writeConfig(), ...extra]);

/** A base commit, then one commit per size adding a file of that many lines. */
function history(t, sizes) {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  repo.write('README.md', lines(1));
  const base = repo.commit('base');
  const shas = sizes.map((n, i) => repo.write(`src/f${i}.js`, lines(n)).commit(`add ${n}`));
  return { repo, base, shas, tip: shas[shas.length - 1] };
}

test('[R16] prints reviewable lines per commit, oldest first, with totals and over-threshold counts', (t) => {
  const { repo, base, shas, tip } = history(t, [5, 150, 450]);
  const r = backtest(repo, `${base}..${tip}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.commits.map((c) => c.sha), shas);
  assert.deepEqual(r.json.commits.map((c) => c.lines), [5, 150, 450]);
  assert.deepEqual(r.json.totals, { commits: 3, lines: 605 });
  assert.deepEqual(r.json.over, { 100: 2, 400: 1, 1000: 0 });
});

test('[R16][E37] a commit is over a threshold only when strictly above it', (t) => {
  const { repo, base, tip } = history(t, [100, 101, 400, 401, 1000, 1001]);
  const r = backtest(repo, `${base}..${tip}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.over, { 100: 5, 400: 3, 1000: 1 });
});

test('[R16] the same exclusions apply: lockfiles and generated paths do not count', (t) => {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  repo.write('README.md', lines(1));
  const base = repo.commit('base');
  repo.write('package-lock.json', lines(5000, 'lock')).write('src/x.js', lines(7));
  const tip = repo.commit('deps and code');
  const r = backtest(repo, `${base}..${tip}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.commits.map((c) => c.lines), [7]);
});

test('[R16][E35] an empty range lists no commits and exits 0', (t) => {
  const { repo, tip } = history(t, [5]);
  const r = backtest(repo, `${tip}..${tip}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.commits, []);
  assert.deepEqual(r.json.totals, { commits: 0, lines: 0 });
  assert.deepEqual(r.json.over, { 100: 0, 400: 0, 1000: 0 });
});

test('[R16][E36] a merge is listed once and measured against its first parent', (t) => {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  repo.write('README.md', lines(1));
  const base = repo.commit('base');
  const trunk = repo.git('rev-parse', '--abbrev-ref', 'HEAD');
  repo.git('checkout', '-q', '-b', 'feature');
  repo.write('src/feature.js', lines(30));
  repo.commit('feature work');
  repo.git('checkout', '-q', trunk);
  const trunkWork = repo.write('src/trunk.js', lines(10)).commit('trunk work');
  repo.git('merge', '--no-ff', '-q', 'feature', '-m', 'merge feature');
  const merge = repo.git('rev-parse', 'HEAD');
  const r = backtest(repo, `${base}..${merge}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.commits.map((c) => c.sha), [trunkWork, merge]);
  assert.deepEqual(r.json.commits.map((c) => c.lines), [10, 30]);
});

test('[R16] the command is read-only', (t) => {
  const { repo, base, tip } = history(t, [5, 12]);
  repo.write('src/app.js', 'uncommitted\n');
  repo.write('untracked.txt', 'x\n');
  const before = repo.state();
  const r = backtest(repo, `${base}..${tip}`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(repo.state(), before);
});

test('[R16] a bad range or a missing config exits 2', (t) => {
  const { repo, base, tip } = history(t, [5]);
  assert.equal(backtest(repo, 'no-such..also-missing').status, 2);
  const noConfig = runGateCli(['budget', `${base}..${tip}`, '--repo', repo.dir, '--config', '/nonexistent/gate.config.json']);
  assert.equal(noConfig.status, 2);
});

test('[R16][R12][E38] the backtest and the gate agree on reviewable lines for the same diff', (t) => {
  const s = scenario({ change: (r) => r.write('src/n.js', lines(7)) });
  t.after(s.cleanup);
  const gate = s.run();
  assert.equal(gate.status, 0, `${gate.stderr}\n${gate.stdout}`);
  const bt = runGateCli(['budget', `${s.snapshot}..${s.head}`, '--repo', s.repo.dir, '--config', s.configPath]);
  assert.equal(bt.status, 0, bt.stderr);
  assert.equal(bt.json.commits.length, 1);
  assert.equal(bt.json.commits[0].sha, s.head);
  assert.equal(bt.json.commits[0].lines, gate.json.reviewableLines);
  assert.equal(gate.json.reviewableLines, 7);
});
