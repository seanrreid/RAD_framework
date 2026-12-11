import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { scrubbedEnv, makeThrowawayHome, ENV_ALLOW_LIST } from '../src/exec.js';

const THROWAWAY = '/tmp/throwaway-home';
const SENSITIVE = {
  HOME: '/Users/real', GH_TOKEN: 'ghp_x', SSH_AUTH_SOCK: '/tmp/agent.sock',
  ANTHROPIC_API_KEY: 'sk-x', NPM_TOKEN: 'npm_x', AWS_SECRET_ACCESS_KEY: 'aws_x',
};

test('[R14][E25] scrubbedEnv drops HOME, tokens, ssh agent, API keys and secrets', () => {
  const env = scrubbedEnv({ source: { ...SENSITIVE, PATH: '/usr/bin', LANG: 'en_US.UTF-8' }, home: THROWAWAY });
  for (const k of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY']) {
    assert.equal(k in env, false, k);
  }
  assert.equal(env.HOME, THROWAWAY);
  assert.equal(Object.values(env).some((v) => v.includes('/Users/real') || v.includes('ghp_')), false);
});

test('[R14][E34] scrubbedEnv: no key matching TOKEN/KEY/SECRET survives even when named oddly', () => {
  const source = { MY_TOKEN: 'a', SOME_KEY: 'b', DB_SECRET: 'c', GITHUB_TOKEN: 'd', PATH: '/bin' };
  const env = scrubbedEnv({ source, home: THROWAWAY });
  assert.deepEqual(Object.keys(env).filter((k) => /TOKEN|KEY|SECRET/i.test(k)), []);
});

test('[R14][E25] scrubbedEnv passes PATH and LANG through', () => {
  const env = scrubbedEnv({ source: { PATH: '/usr/bin:/bin', LANG: 'C' }, home: THROWAWAY });
  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.LANG, 'C');
});

test('[R14][E25] scrubbedEnv never mutates the source and returns a fresh object', () => {
  const source = Object.freeze({ ...SENSITIVE, PATH: '/bin' });
  const snapshot = JSON.stringify(source);
  const env = scrubbedEnv({ source, home: THROWAWAY });
  assert.equal(JSON.stringify(source), snapshot);
  assert.notEqual(env, source);
  env.PATH = 'changed';
  assert.equal(source.PATH, '/bin');
});

test('[R14][E25] scrubbedEnv: empty source gives only HOME', () => {
  assert.deepEqual(scrubbedEnv({ source: {}, home: THROWAWAY }), { HOME: THROWAWAY });
});

test('[R14][E25] scrubbedEnv throws when home is missing, empty or not a string', () => {
  assert.throws(() => scrubbedEnv({ source: {} }), /home/);
  assert.throws(() => scrubbedEnv({ source: {}, home: '' }), /home/);
  assert.throws(() => scrubbedEnv({ source: {}, home: 5 }), /home/);
  assert.throws(() => scrubbedEnv(), /home/);
});

test('[R14][E25] scrubbedEnv throws on a non-object source', () => {
  assert.throws(() => scrubbedEnv({ source: null, home: THROWAWAY }), /source/);
});

test('[R14][E25] the allow-list is frozen and contains no credential-bearing names', () => {
  assert.equal(Object.isFrozen(ENV_ALLOW_LIST), true);
  assert.equal(ENV_ALLOW_LIST.some((k) => /TOKEN|KEY|SECRET|SSH|HOME/i.test(k)), false);
});

test('[R14][E25] makeThrowawayHome creates an empty directory and cleanup removes it', () => {
  const { dir, cleanup } = makeThrowawayHome();
  assert.equal(statSync(dir).isDirectory(), true);
  cleanup();
  assert.equal(existsSync(dir), false);
  cleanup(); // idempotent
});

// ---- runChecks (R6) ----
import { runChecks } from '../src/exec.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const chk = (id, command, extra = {}) => ({ id, cites: ['R1'], command, line: 10, baseline: null, ...extra });
const specOf = (...checks) => ({ ok: true, checks });
const fakeRun = (status) => () => ({ status });

test('[R6][E6] a check that exits zero pre-change fails', () => {
  const f = runChecks(specOf(chk('C1', 'true')), { cwd: '/tmp', env: {}, run: fakeRun(0) });
  assert.equal(f.length, 1);
  assert.equal(f[0].rule, 'R6');
  assert.equal(f[0].line, 10);
  assert.match(f[0].message, /passes pre-change/);
});

test('[R6][E6] a check that exits non-zero passes the stage', () => {
  assert.deepEqual(runChecks(specOf(chk('C1', 'x')), { cwd: '/tmp', env: {}, run: fakeRun(1) }), []);
});

test('[R6][E17] a crash or timeout (null status) counts as red', () => {
  const run = () => ({ status: null, signal: 'SIGTERM', error: new Error('ETIMEDOUT') });
  assert.deepEqual(runChecks(specOf(chk('C1', 'x')), { cwd: '/tmp', env: {}, run }), []);
  assert.deepEqual(runChecks(specOf(chk('C1', 'x')), { cwd: '/tmp', env: {}, run: () => undefined }), []);
});

test('[R6][E17] --test-name-pattern zero exit warns it may match no tests', () => {
  const f = runChecks(specOf(chk('C1', 'node --test --test-name-pattern "x" t.js')), { cwd: '/tmp', env: {}, run: fakeRun(0) });
  assert.match(f[0].message, /may match no tests/);
});

test('[R6][E6] Baseline: green with a reason is skipped, without a reason fails', () => {
  let calls = 0;
  const run = () => { calls++; return { status: 0 }; };
  const ok = runChecks(specOf(chk('C1', 'true', { baseline: { reason: 'refactor, no behaviour change' } })), { cwd: '/tmp', env: {}, run });
  assert.deepEqual(ok, []);
  assert.equal(calls, 0);
  const bad = runChecks(specOf(chk('C2', 'true', { baseline: { reason: '  ' } })), { cwd: '/tmp', env: {}, run });
  assert.equal(bad.length, 1);
  assert.match(bad[0].message, /without a reason/);
});

test('[R6][E6] no checks yields no failures; unparsed spec or missing cwd fail structurally', () => {
  assert.deepEqual(runChecks(specOf(), { cwd: '/tmp', env: {}, run: fakeRun(0) }), []);
  assert.equal(runChecks({ ok: false }, { cwd: '/tmp' })[0].rule, 'R6');
  assert.equal(runChecks(null, { cwd: '/tmp' })[0].rule, 'R6');
  assert.equal(runChecks(specOf(chk('C1', 'x')), {})[0].rule, 'R6');
});

test('[R6][E6][E17] the runner receives cwd, scrubbed env and timeout', () => {
  const seen = [];
  runChecks(specOf(chk('C1', 'x')), { cwd: '/work', timeoutMs: 123, run: (cmd, o) => { seen.push(o); return { status: 1 }; } });
  assert.equal(seen[0].cwd, '/work');
  assert.equal(seen[0].timeoutMs, 123);
  assert.equal('GH_TOKEN' in seen[0].env, false);
  assert.match(seen[0].env.HOME, /rad-home-/);
});

test('[R6][E6][E17] integration: real process exit 1 is red, exit 0 is a failure, under the scrubbed env', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rad-exec-'));
  try {
    process.env.RAD_TEST_TOKEN = 'leak';
    const red = `node -e 'process.exit(process.env.RAD_TEST_TOKEN ? 0 : 1)'`;
    assert.deepEqual(runChecks(specOf(chk('C1', red)), { cwd: dir }), []);
    const green = runChecks(specOf(chk('C2', `node -e 'process.exit(0)'`)), { cwd: dir });
    assert.equal(green.length, 1);
  } finally {
    delete process.env.RAD_TEST_TOKEN;
    rmSync(dir, { recursive: true, force: true });
  }
});
