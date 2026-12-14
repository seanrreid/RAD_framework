// M4c-2 the queue: config, event types and the open-run count (M4c-2 R1, R2, R3, R7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { RUN_CONFIG } from './helpers/launchrepo.js';
import { addRun, rawConfig } from './helpers/queuefix.js';
import { makeRepo } from './helpers/gitrepo.js';
import { appendEvent, logPath, readEvents } from '../src/events.js';
import { loadRunConfig, loadQueueCap, DEFAULT_RUN_CONFIG_PATH } from '../src/run-config.js';
import { openRuns } from '../src/queue.js';

const FULL = { claudePath: process.execPath, ...RUN_CONFIG };
const withCap = (queueCap) => rawConfig({ ...FULL, queueCap });
const withoutCap = () => { const c = { ...FULL }; delete c.queueCap; return rawConfig(c); };

function repoWithCommit() {
  const repo = makeRepo();
  repo.write('a', 'a\n').commit('init');
  return repo;
}

// ---- R1: queueCap ----

test('[R1] a positive integer queueCap loads in both loaders', () => {
  for (const n of [1, 2, 7]) {
    assert.equal(loadRunConfig(withCap(n)).queueCap, n);
    assert.equal(loadQueueCap(withCap(n)), n);
  }
});

test('[R1][E3][E4][E5] an absent, zero, negative, fractional or non-numeric queueCap fails naming queueCap', () => {
  assert.throws(() => loadRunConfig(withoutCap()), /queueCap/);
  assert.throws(() => loadQueueCap(withoutCap()), /queueCap/);
  for (const bad of [0, -1, 1.5, '2', [], {}, null, true, 1e999]) {
    assert.throws(() => loadRunConfig(withCap(bad)), /queueCap/, `full loader accepted ${JSON.stringify(bad)}`);
    assert.throws(() => loadQueueCap(withCap(bad)), /queueCap/, `cap loader accepted ${JSON.stringify(bad)}`);
  }
});

test('[R1] the cap loader reads only queueCap and validates nothing else', () => {
  assert.equal(loadQueueCap(rawConfig({ queueCap: 3 })), 3);
  assert.equal(loadQueueCap(rawConfig({ queueCap: 3, claudePath: '/nonexistent/claude', model: 7, retries: 'x' })), 3);
  assert.throws(() => loadRunConfig(rawConfig({ queueCap: 3 })), /config/i);
});

test('[R1] an unreadable or unparsable config file fails the cap loader', () => {
  assert.throws(() => loadQueueCap('/nonexistent/run.config.json'), /config/i);
  assert.throws(() => loadQueueCap(rawConfig('{ not json')), /config/i);
  assert.throws(() => loadQueueCap(rawConfig('[]')), /config/i);
});

test('[R1][E17] the shipped config has queueCap 2', () => {
  assert.equal(JSON.parse(readFileSync(DEFAULT_RUN_CONFIG_PATH, 'utf8')).queueCap, 2);
  assert.equal(loadQueueCap(), 2);
});

// ---- R2: event types ----

test('[R2][E16] the log accepts landed and discarded and still rejects an unknown type', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  assert.equal(appendEvent(repo.dir, 'spec.md', { type: 'landed', runId: 'r1' }).type, 'landed');
  assert.equal(appendEvent(repo.dir, 'spec.md', { type: 'discarded', runId: 'r1' }).type, 'discarded');
  assert.throws(() => appendEvent(repo.dir, 'spec.md', { type: 'bogus' }));
  assert.equal(readEvents(repo.dir, 'spec.md').length, 2);
});

// ---- R3: the open runs ----

test('[R3][E1] a repository with no logs has no open runs', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  assert.deepEqual(openRuns(repo.dir), []);
});

test('[R3] a delivered run with no landed or discarded event is open, with its id, spec, head and time', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-a', 'delivered', { head: 'abc123' });
  const [run, ...rest] = openRuns(repo.dir);
  assert.equal(rest.length, 0);
  assert.equal(run.runId, 'run-a');
  assert.equal(run.spec, 'spec.md');
  assert.equal(run.head, 'abc123');
  const end = readEvents(repo.dir, 'spec.md').find((e) => e.type === 'run-end');
  assert.equal(run.deliveredAt, end.at);
});

test('[R7][E9] stopped runs and runs still in progress are not open', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  for (const result of ['blocked', 'timeout', 'retries-exhausted', 'no-progress', 'error', 'session-error']) {
    addRun(repo.dir, 'spec.md', `run-${result}`, result);
  }
  addRun(repo.dir, 'spec.md', 'run-live', null);
  assert.deepEqual(openRuns(repo.dir), []);
});

test('[R3][E10] a landed run and a discarded run are not open; their neighbours still are', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-landed', 'delivered', { landed: true });
  addRun(repo.dir, 'spec.md', 'run-discarded', 'delivered', { discarded: true });
  addRun(repo.dir, 'spec.md', 'run-open', 'delivered');
  assert.deepEqual(openRuns(repo.dir).map((r) => r.runId), ['run-open']);
});

test('[R3][E11][E19] runs of different specs are counted together, oldest delivery first', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-1', 'delivered');
  addRun(repo.dir, 'docs/other.md', 'run-2', 'delivered');
  addRun(repo.dir, 'spec.md', 'run-3', 'delivered');
  const open = openRuns(repo.dir);
  assert.deepEqual(open.map((r) => [r.runId, r.spec]), [['run-1', 'spec.md'], ['run-2', 'docs/other.md'], ['run-3', 'spec.md']]);
});

test('[R3][E12][E4] a damaged log in any spec makes the count fail, even when the others are fine', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-1', 'delivered');
  addRun(repo.dir, 'docs/other.md', 'run-2', 'delivered');
  const path = logPath(repo.dir, 'docs/other.md');
  const text = readFileSync(path, 'utf8');
  writeFileSync(path, `${text}[]\n`);
  assert.throws(() => openRuns(repo.dir), /line/);
  writeFileSync(path, text.replace('run-2', 'run-X'));
  assert.throws(() => openRuns(repo.dir));
});

test('[R3][E18] a lock file beside a log is not read as a log', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-1', 'delivered');
  writeFileSync(`${logPath(repo.dir, 'spec.md')}.lock`, 'held');
  writeFileSync(`${logPath(repo.dir, 'docs/other.md')}.lock`, 'held');
  assert.deepEqual(openRuns(repo.dir).map((r) => r.runId), ['run-1']);
});

test('[R3] a run whose landed event sits after later events is still closed, and ids are not confused across runs', (t) => {
  const repo = repoWithCommit();
  t.after(repo.cleanup);
  addRun(repo.dir, 'spec.md', 'run-a', 'delivered');
  addRun(repo.dir, 'spec.md', 'run-b', 'delivered');
  appendEvent(repo.dir, 'spec.md', { type: 'landed', runId: 'run-a' });
  assert.deepEqual(openRuns(repo.dir).map((r) => r.runId), ['run-b']);
});
