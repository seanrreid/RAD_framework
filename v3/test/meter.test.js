// M4b live stream reading and `rad meter` (M4b R4, R5; PRD R12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchRepo, init, assistant, result, GOOD_STREAM } from './helpers/launchrepo.js';
import { runRad, meterDir } from './helpers/radbin.js';
import { createStreamTracker, summarizeStream, sessionEnv } from '../src/session.js';

const ENV_BASE = { PATH: process.env.PATH };
const lines = (events) => events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));
const minutes = (text, label) => {
  const m = new RegExp(`^${label}: (\\d+)m(\\d{2})s$`, 'm').exec(text);
  assert.ok(m, `no "${label}: <m>m<ss>s" line in:\n${text}`);
  return Number(m[1]) * 60 + Number(m[2]);
};

// ---- R4: reading as it arrives ----

test('[R4] the stream tracker, fed line by line, agrees with the whole-stream summary', () => {
  const noisy = lines(['junk', ...GOOD_STREAM, '[]']);
  const tracker = createStreamTracker();
  for (const line of noisy) tracker.push(line);
  assert.deepEqual(tracker.summary(), summarizeStream(noisy));
  assert.deepEqual(createStreamTracker().summary(), summarizeStream([]));
});

test('[R4] the tracker summary is current after every pushed line', () => {
  const tracker = createStreamTracker();
  tracker.push(JSON.stringify(init()));
  assert.equal(tracker.summary().turns, 0);
  tracker.push(JSON.stringify(assistant({ output_tokens: 7 })));
  assert.equal(tracker.summary().turns, 1);
  assert.equal(tracker.summary().tokens.output, 7);
  tracker.push(JSON.stringify(assistant({ output_tokens: 5 })));
  assert.equal(tracker.summary().tokens.output, 12);
});

test('[R4][E10][E3] meter.json exists before the first turn, with zero counts and the ceiling', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const atStart = JSON.parse(L.fake.record().meterAtStart);
  assert.equal(typeof atStart.startedAt, 'number');
  assert.equal(atStart.ceilingMs, 90 * 60_000);
  assert.equal(atStart.turns, 0);
  assert.deepEqual(atStart.tokens, { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });
});

test('[R4][E10] meter.json follows the assistant messages and is written atomically', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const meter = JSON.parse(readFileSync(join(L.dir(), 'meter.json'), 'utf8'));
  assert.equal(meter.turns, 2);
  assert.deepEqual(meter.tokens, { input: 5, output: 20, cacheCreation: 100, cacheRead: 50 });
  assert.deepEqual(readdirSync(L.dir()).filter((f) => f.endsWith('.tmp')), []);
});

// ---- R5: rad meter ----

test('[R5][E11][E13] rad meter from inside a running session shows tokens so far, time left, and no dollars', (t) => {
  const steps = [
    { print: [init(), assistant({ input_tokens: 2, output_tokens: 16, cache_creation_input_tokens: 100 })] },
    { sleep: 900 },
    { rad: ['meter'] },
    { print: [result()], exit: 0 },
  ];
  const L = launchRepo({ scenario: { steps } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const call = L.fake.record().radCalls[0];
  assert.equal(call.status, 0, call.stderr);
  assert.match(call.stdout, /^turns: 1$/m);
  assert.match(call.stdout, /^tokens: input 2, output 16, cache-write 100, cache-read 0$/m);
  assert.ok(minutes(call.stdout, 'remaining') <= 90 * 60);
  assert.ok(minutes(call.stdout, 'remaining') > 89 * 60);
  assert.ok(minutes(call.stdout, 'elapsed') < 60);
  assert.equal(call.stdout.includes('$'), false, call.stdout);
});

test('[R5][E3] rad meter before any turn prints zero turns and zero tokens', () => {
  const dir = meterDir();
  const out = runRad(['meter'], { ...ENV_BASE, RAD_RUN_DIR: dir });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^turns: 0$/m);
  assert.match(out.stdout, /^tokens: input 0, output 0, cache-write 0, cache-read 0$/m);
});

test('[R5][E12] after the ceiling has passed, remaining is zero, not negative', () => {
  const dir = meterDir({ startedAt: Date.now() - 10 * 60_000, ceilingMs: 60_000 });
  const out = runRad(['meter'], { ...ENV_BASE, RAD_RUN_DIR: dir });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^remaining: 0m00s$/m);
  assert.ok(minutes(out.stdout, 'elapsed') >= 10 * 60);
  assert.equal(/-\d/.test(out.stdout), false, out.stdout);
});

test('[R5][E2] rad meter with RAD_RUN_DIR unset, or without a meter file, exits 2 and says why', () => {
  const unset = runRad(['meter'], ENV_BASE);
  assert.equal(unset.status, 2);
  assert.match(unset.stderr, /RAD_RUN_DIR/);
  const noFile = runRad(['meter'], { ...ENV_BASE, RAD_RUN_DIR: '/nonexistent/run/dir' });
  assert.equal(noFile.status, 2);
  assert.ok(noFile.stderr.length > 0);
});

test('[R5][E2] rad meter on a damaged meter file exits 2', () => {
  for (const content of ['not json', '[]', '{"startedAt":"x"}', '{}']) {
    const dir = meterDir();
    writeFileSync(join(dir, 'meter.json'), content);
    const out = runRad(['meter'], { ...ENV_BASE, RAD_RUN_DIR: dir });
    assert.equal(out.status, 2, `accepted ${content}`);
    assert.ok(out.stderr.length > 0);
  }
});

test('[R5][E14] the session gets RAD_RUN_DIR set to the run directory and no other new variable', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const env = L.fake.record().env;
  assert.equal(realpathSync(env.RAD_RUN_DIR), realpathSync(L.dir()));
  const allowed = new Set(['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'GH_CONFIG_DIR', 'RAD_RUN_DIR']);
  const extra = Object.keys(env).filter((k) => !allowed.has(k) && !/^(PWD|SHLVL|_|OLDPWD|__CF_USER_TEXT_ENCODING)$/.test(k));
  assert.deepEqual(extra, []);
});

test('[R5] sessionEnv adds only what it is given in its optional third argument', () => {
  const env = sessionEnv({ PATH: '/bin', HOME: '/h', USER: 'u' }, '/g', { RAD_RUN_DIR: '/r' });
  assert.equal(env.RAD_RUN_DIR, '/r');
  assert.equal(env.GH_CONFIG_DIR, '/g');
  assert.equal('RAD_RUN_DIR' in sessionEnv({ PATH: '/bin' }, '/g'), false);
});
