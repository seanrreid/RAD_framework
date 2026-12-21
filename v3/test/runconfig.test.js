// M4a runner config, Budget lint and ceilings (M4a R1, R2, R3; PRD R13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { makeTmp } from './helpers/gitrepo.js';
import { specText } from './helpers/spec.js';
import { RUN_CONFIG } from './helpers/launchrepo.js';
import { parseSpec } from '../src/spec.js';
import { lintStatic } from '../src/lint-static.js';
import { loadRunConfig, DEFAULT_RUN_CONFIG_PATH } from '../src/run-config.js';
import { resolveCeilings } from '../src/ceilings.js';

const SMALL_SCOPE = 'src/app.js'; // an explicit file, so the computed size is `small`
const lintBudget = (budget, scope = 'src/**') =>
  lintStatic(parseSpec(specText({ scope, budget })), { runConfig: RUN_CONFIG });
const ceilings = (budget, scope = 'src/**') => resolveCeilings(parseSpec(specText({ scope, budget })), RUN_CONFIG);

function configFile(mutate = (c) => c, name = 'run.config.json') {
  const dir = makeTmp('rad-m4a-cfg-');
  const path = join(dir, name);
  const base = JSON.parse(JSON.stringify({ claudePath: process.execPath, ...RUN_CONFIG }));
  const value = mutate(base);
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}

// ---- R1: config ----

test('[R1] a complete config loads and returns its values', () => {
  const c = loadRunConfig(configFile());
  assert.equal(c.claudePath, process.execPath);
  assert.equal(c.model, 'test-model');
  assert.deepEqual(c.ceilings.hardCap, { usd: 30, minutes: 180 });
  assert.equal(c.timeOnly, false);
});

test('[R1] the shipped v3/run.config.json is valid apart from where claude is installed on this machine', () => {
  const shipped = JSON.parse(readFileSync(DEFAULT_RUN_CONFIG_PATH, 'utf8'));
  assert.ok(shipped.claudePath.startsWith('/') || shipped.claudePath.startsWith('~/'), 'claudePath must be absolute or start with ~/');
  const c = loadRunConfig(configFile(() => ({ ...shipped, claudePath: process.execPath })));
  assert.ok(c.model.length > 0);
  assert.ok(c.runsRoot.startsWith('/'), `runsRoot ${c.runsRoot}`);
  assert.equal(c.runsRoot.split('/').includes('.git'), false);
});

test('[R1][E3] a missing or unparsable file throws', () => {
  assert.throws(() => loadRunConfig('/nonexistent/run.config.json'), /config/i);
  assert.throws(() => loadRunConfig(configFile(() => '{ not json')), /config/i);
  assert.throws(() => loadRunConfig(configFile(() => '[]')), /config/i);
});

test('[R1][E3] each absent key, an empty model and a relative claudePath throw naming the key', () => {
  for (const key of ['claudePath', 'model', 'ceilings', 'timeOnly', 'runsRoot']) {
    assert.throws(() => loadRunConfig(configFile((c) => { delete c[key]; return c; })), new RegExp(key), `absent ${key}`);
  }
  for (const size of ['small', 'normal', 'hardCap']) {
    assert.throws(() => loadRunConfig(configFile((c) => { delete c.ceilings[size]; return c; })), new RegExp(size));
  }
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, model: '' }))), /model/);
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, model: 7 }))), /model/);
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, claudePath: 'claude' }))), /claudePath/);
});

test('[R1][E3] wrong types for timeOnly and the ceiling numbers throw', () => {
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, timeOnly: 'yes' }))), /timeOnly/);
  for (const bad of [0, -1, '5', null, NaN]) {
    assert.throws(() => loadRunConfig(configFile((c) => { c.ceilings.normal.usd = bad; return c; })), /usd/, `usd ${bad}`);
  }
  for (const bad of [0, -3, 1.5, '90', null]) {
    assert.throws(() => loadRunConfig(configFile((c) => { c.ceilings.small.minutes = bad; return c; })), /minutes/, `minutes ${bad}`);
  }
});

test('[R1][E5] ceilings that are an array or a string throw', () => {
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, ceilings: [] }))), /ceilings/);
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, ceilings: 'normal' }))), /ceilings/);
});

test('[R1][E26] a claudePath that does not exist, is a directory or is not executable throws', () => {
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, claudePath: '/nonexistent/bin/claude' }))), /claudePath/);
  const dir = makeTmp('rad-m4a-notexec-');
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, claudePath: dir }))), /claudePath/);
  const file = join(dir, 'claude');
  writeFileSync(file, 'x');
  chmodSync(file, 0o644);
  assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, claudePath: file }))), /claudePath/);
  mkdirSync(join(dir, 'sub'));
});

test('[R1][E27] a relative runsRoot, or one with a .git segment, throws naming runsRoot', () => {
  for (const bad of ['runs', './runs', '../runs', '/home/me/repo/.git/rad-v3/runs', '/a/.git', '', 5]) {
    assert.throws(() => loadRunConfig(configFile((c) => ({ ...c, runsRoot: bad }))), /runsRoot/, `accepted ${JSON.stringify(bad)}`);
  }
});

test('[R1] runsRoot may start with ~/, which expands to the home directory', () => {
  const c = loadRunConfig(configFile((cfg) => ({ ...cfg, runsRoot: '~/.rad-v3/runs' })));
  assert.equal(c.runsRoot, join(homedir(), '.rad-v3', 'runs'));
  assert.equal(loadRunConfig(configFile((cfg) => ({ ...cfg, runsRoot: '/var/rad/runs' }))).runsRoot, '/var/rad/runs');
});

// ---- R2: Budget lint ----

test('[R2] valid Budget values lint clean', () => {
  for (const v of ['default', '$5', '30 min', '$5 / 30 min', '30 min, $5', '$2.50', '$10 / 90 min']) {
    assert.deepEqual(lintBudget(v), [], `rejected ${v}`);
  }
});

test('[R2][E4] a zero, negative or non-numeric part fails lint', () => {
  for (const v of ['$0', '0 min', '-5 min', '$-1', '$abc', 'abc min', '1.5 min', '$']) {
    assert.ok(lintBudget(v).length > 0, `accepted ${v}`);
  }
});

test('[R2][E6] a malformed Budget fails lint: wrong words, repeated parts, empty parts', () => {
  for (const v of ['5 dollars', '$5 / $6', '10 min / 20 min', '$5 //', ', ,', '$5 / ', 'fast']) {
    assert.ok(lintBudget(v).length > 0, `accepted ${v}`);
  }
});

test('[R2][E7] a small spec above a small ceiling fails; at the ceiling passes', () => {
  assert.deepEqual(lintBudget('$2', SMALL_SCOPE), []);
  assert.deepEqual(lintBudget('10 min', SMALL_SCOPE), []);
  assert.ok(lintBudget('$3', SMALL_SCOPE).length > 0);
  assert.ok(lintBudget('11 min', SMALL_SCOPE).length > 0);
  assert.ok(lintBudget('$1 / 11 min', SMALL_SCOPE).length > 0);
});

test('[R2][E7] a normal spec may exceed the normal default up to the hard cap, not past it', () => {
  assert.deepEqual(lintBudget('$20 / 120 min'), []);
  assert.deepEqual(lintBudget('$30 / 180 min'), []);
  assert.ok(lintBudget('$31').length > 0);
  assert.ok(lintBudget('181 min').length > 0);
});

// ---- R3: resolving ceilings ----

test('[R3][E8] an absent, default or partial Budget takes the size default for what it omits', () => {
  assert.deepEqual(ceilings('default'), { usd: 10, minutes: 90 });
  assert.deepEqual(ceilings('default', SMALL_SCOPE), { usd: 2, minutes: 10 });
  assert.deepEqual(ceilings('$5'), { usd: 5, minutes: 90 });
  assert.deepEqual(ceilings('30 min'), { usd: 10, minutes: 30 });
  assert.deepEqual(ceilings('$1.5', SMALL_SCOPE), { usd: 1.5, minutes: 10 });
});

test('[R3] a raised or lowered Budget is used as written', () => {
  assert.deepEqual(ceilings('$25 / 120 min'), { usd: 25, minutes: 120 });
  assert.deepEqual(ceilings('30 min, $5'), { usd: 5, minutes: 30 });
});

test('[R3][E8] a spec with no Budget line takes the size default', () => {
  const text = specText({ scope: 'src/**' }).replace(/^Budget:.*\n/m, '');
  assert.ok(!/^Budget:/m.test(text));
  assert.deepEqual(resolveCeilings(parseSpec(text), RUN_CONFIG), { usd: 10, minutes: 90 });
});
