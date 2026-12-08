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
