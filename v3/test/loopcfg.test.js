// M4c-1 config, session command line and session ids (M4c-1 R1, R2, R3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmp } from './helpers/gitrepo.js';
import { RUN_CONFIG, launchRepo, init, assistant, result, SESSION_ID, SPEC } from './helpers/launchrepo.js';
import { loadRunConfig, DEFAULT_RUN_CONFIG_PATH } from '../src/run-config.js';
import { buildSessionArgs, createStreamTracker, summarizeStream } from '../src/session.js';
import { readEvents } from '../src/events.js';

const TOOLS = 'Bash,Read,Edit,Write';

function configWith(mutate) {
  const config = JSON.parse(JSON.stringify({ claudePath: process.execPath, ...RUN_CONFIG }));
  const value = mutate(config);
  const path = join(makeTmp('rad-m4c-cfg-'), 'run.config.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

// ---- R1: retries ----

test('[R1] retries of 0, 2 and 5 load as written', () => {
  for (const n of [0, 2, 5]) {
    assert.equal(loadRunConfig(configWith((c) => ({ ...c, retries: n }))).retries, n);
  }
});

test('[R1][E4][E5] a missing, negative, fractional or non-numeric retries fails naming retries', () => {
  assert.throws(() => loadRunConfig(configWith((c) => { delete c.retries; return c; })), /retries/);
  for (const bad of [-1, 1.5, '2', [], {}, null, true, 1e999]) {
    assert.throws(() => loadRunConfig(configWith((c) => ({ ...c, retries: bad }))), /retries/, `accepted ${JSON.stringify(bad)}`);
  }
});

test('[R1] the shipped run config has retries 2', () => {
  assert.equal(JSON.parse(readFileSync(DEFAULT_RUN_CONFIG_PATH, 'utf8')).retries, 2);
});

// ---- R2: the command line ----

test('[R2][E6] a first session has no --no-session-persistence and no --resume', () => {
  const args = buildSessionArgs({ model: 'm', prompt: 'p', usd: 3, timeOnly: false });
  assert.ok(!args.includes('--no-session-persistence'));
  assert.ok(!args.includes('--resume'));
  assert.deepEqual(args, [
    '-p', 'p', '--model', 'm', '--output-format', 'stream-json', '--verbose', '--restricted', '--tools', TOOLS,
    '--allowedTools', TOOLS, '--strict-mcp-config', '--disable-slash-commands', '--max-budget-usd', '3',
  ]);
});

test('[R2][E7] a session id puts --resume <id> directly after the prompt and changes nothing else', () => {
  const first = buildSessionArgs({ model: 'm', prompt: 'p', usd: 3, timeOnly: false });
  const resumed = buildSessionArgs({ model: 'm', prompt: 'retry', usd: 2.5, timeOnly: false, resumeId: 'abc-123' });
  assert.deepEqual(resumed.slice(0, 4), ['-p', 'retry', '--resume', 'abc-123']);
  assert.deepEqual(resumed.slice(4, -1), first.slice(2, -1));
  assert.deepEqual(resumed.slice(-2), ['--max-budget-usd', '2.5']);
});

test('[R2] a resumed session in time-only mode still has --resume and no budget flag', () => {
  const args = buildSessionArgs({ model: 'm', prompt: 'p', usd: 3, timeOnly: true, resumeId: 'id' });
  assert.deepEqual(args.slice(0, 4), ['-p', 'p', '--resume', 'id']);
  assert.ok(!args.includes('--max-budget-usd'));
});

// ---- R3: session ids and attempts ----

test('[R3][E8] the summary exposes the session id from init, and null when init has none', () => {
  assert.equal(summarizeStream([JSON.stringify(init())]).sessionId, SESSION_ID);
  assert.equal(summarizeStream([JSON.stringify({ type: 'system', subtype: 'init', model: 'm' })]).sessionId, null);
  assert.equal(summarizeStream([]).sessionId, null);
  assert.equal(summarizeStream([JSON.stringify(result())]).sessionId, null);
  const t = createStreamTracker();
  t.push(JSON.stringify(init('m', 'first')));
  t.push(JSON.stringify(init('m', 'second')));
  assert.equal(t.summary().sessionId, 'first');
});

test('[R3] the session-end event of a launched session carries sessionId and attempt 1', (t) => {
  const L = launchRepo({ scenario: { lines: [init(), assistant({ output_tokens: 1 }), result()] } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const end = readEvents(L.repo.dir, SPEC).find((e) => e.type === 'session-end');
  assert.equal(end.sessionId, SESSION_ID);
  assert.equal(end.attempt, 1);
});

test('[R3] a session that reports no id gets a null sessionId in its event', (t) => {
  const noId = { type: 'system', subtype: 'init', model: 'test-model' };
  const L = launchRepo({ scenario: { lines: [noId, assistant(), result()] } });
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  assert.equal(readEvents(L.repo.dir, SPEC).find((e) => e.type === 'session-end').sessionId, null);
});

test('[R2] a launched first session is started without --no-session-persistence or --resume', (t) => {
  const L = launchRepo();
  t.after(L.cleanup);
  assert.equal(L.launch().status, 0);
  const argv = L.fake.record().argv;
  assert.ok(!argv.includes('--no-session-persistence'));
  assert.ok(!argv.includes('--resume'));
});
