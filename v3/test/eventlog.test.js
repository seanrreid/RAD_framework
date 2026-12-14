// M3 append-only event log (M3 R3, R4, R5; PRD R21).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeRepo } from './helpers/gitrepo.js';
import { appendEvent, readEvents, logPath, latestRunStart } from '../src/events.js';

const SPEC = 'spec.md';
const ZEROS = '0'.repeat(64);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const fileLines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean);

function repoWithLog(n = 3) {
  const repo = makeRepo();
  repo.write('README.md', 'x\n').commit('init');
  for (let i = 0; i < n; i++) appendEvent(repo.dir, SPEC, { type: i === 0 ? 'approved' : 'run-start', n: i });
  return repo;
}

test('[R3] the first event has seq 1, the zero prev and an ISO time; the next chains to its line hash', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.write('a', 'a\n').commit('init');
  const first = appendEvent(repo.dir, SPEC, { type: 'approved', fingerprint: 'f' });
  assert.equal(first.seq, 1);
  assert.equal(first.type, 'approved');
  assert.equal(first.prev, ZEROS);
  assert.equal(new Date(first.at).toISOString(), first.at);
  const second = appendEvent(repo.dir, SPEC, { type: 'run-start' });
  assert.equal(second.seq, 2);
  assert.equal(second.prev, sha256(fileLines(logPath(repo.dir, SPEC))[0]));
  assert.deepEqual(readEvents(repo.dir, SPEC).map((e) => e.seq), [1, 2]);
  assert.equal(readEvents(repo.dir, SPEC)[0].fingerprint, 'f');
});

test('[R3] the log lives under .git, one file per spec path, and leaves the working tree clean', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.write('a', 'a\n').commit('init');
  appendEvent(repo.dir, SPEC, { type: 'approved' });
  const a = logPath(repo.dir, SPEC);
  const b = logPath(repo.dir, 'docs/other.md');
  assert.ok(a.startsWith(join(repo.dir, '.git')), `log at ${a}`);
  assert.notEqual(a, b);
  assert.ok(existsSync(a));
  assert.equal(repo.git('status', '--porcelain'), '');
});

test('[R3] an append only adds bytes: earlier content is a prefix of the new content', (t) => {
  const repo = repoWithLog(2);
  t.after(repo.cleanup);
  const before = readFileSync(logPath(repo.dir, SPEC), 'utf8');
  appendEvent(repo.dir, SPEC, { type: 'run-start' });
  const after = readFileSync(logPath(repo.dir, SPEC), 'utf8');
  assert.ok(after.startsWith(before));
  assert.ok(after.length > before.length);
});

test('[R3] appending leaves no lock file behind', (t) => {
  const repo = repoWithLog(1);
  t.after(repo.cleanup);
  assert.equal(existsSync(`${logPath(repo.dir, SPEC)}.lock`), false);
});

test('[R4][E2] a missing log reads as an empty list', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.write('a', 'a\n').commit('init');
  assert.deepEqual(readEvents(repo.dir, SPEC), []);
});

test('[R4][E4] a line that is JSON but not an object fails naming the line', (t) => {
  for (const bad of ['[]', '"text"', '7', 'null']) {
    const repo = repoWithLog(1);
    t.after(repo.cleanup);
    appendFileSync(logPath(repo.dir, SPEC), `${bad}\n`);
    assert.throws(() => readEvents(repo.dir, SPEC), /line 2/, `accepted ${bad}`);
  }
});

test('[R4] a line that is not JSON fails naming the line', (t) => {
  const repo = repoWithLog(2);
  t.after(repo.cleanup);
  appendFileSync(logPath(repo.dir, SPEC), 'not json\n');
  assert.throws(() => readEvents(repo.dir, SPEC), /line 3/);
});

test('[R4] an event type outside approved and run-start fails naming the line', (t) => {
  const repo = repoWithLog(1);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const prev = sha256(fileLines(path)[0]);
  appendFileSync(path, `${JSON.stringify({ seq: 2, type: 'bogus', at: new Date().toISOString(), prev })}\n`);
  assert.throws(() => readEvents(repo.dir, SPEC), /line 2/);
});

test('[R4][E19] a deleted middle line makes reading fail', (t) => {
  const repo = repoWithLog(3);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const [a, , c] = fileLines(path);
  writeFileSync(path, `${a}\n${c}\n`);
  assert.throws(() => readEvents(repo.dir, SPEC), /line 2/);
});

test('[R4][E19] reordered lines make reading fail', (t) => {
  const repo = repoWithLog(3);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const [a, b, c] = fileLines(path);
  writeFileSync(path, `${a}\n${c}\n${b}\n`);
  assert.throws(() => readEvents(repo.dir, SPEC), /line 2/);
});

test('[R4][E20] an edit to an earlier line breaks the chain at the next line', (t) => {
  const repo = repoWithLog(3);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const [a, b, c] = fileLines(path);
  const edited = JSON.stringify({ ...JSON.parse(a), n: 99 });
  writeFileSync(path, `${edited}\n${b}\n${c}\n`);
  assert.throws(() => readEvents(repo.dir, SPEC), /line 2/);
});

test('[R4] appending to a damaged log fails and writes nothing', (t) => {
  const repo = repoWithLog(2);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const [a, b] = fileLines(path);
  writeFileSync(path, `${JSON.stringify({ ...JSON.parse(a), n: 99 })}\n${b}\n`);
  const damaged = readFileSync(path, 'utf8');
  assert.throws(() => appendEvent(repo.dir, SPEC, { type: 'run-start' }));
  assert.equal(readFileSync(path, 'utf8'), damaged);
});

test('[R5][E21] an existing lock makes the append fail, leaving the log and the lock untouched', (t) => {
  const repo = repoWithLog(1);
  t.after(repo.cleanup);
  const path = logPath(repo.dir, SPEC);
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, 'held');
  const before = readFileSync(path, 'utf8');
  assert.throws(() => appendEvent(repo.dir, SPEC, { type: 'run-start' }), /lock/i);
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(readFileSync(lock, 'utf8'), 'held');
});

test('[R5] the lock is released after a failed append too', (t) => {
  const repo = repoWithLog(1);
  t.after(repo.cleanup);
  assert.throws(() => appendEvent(repo.dir, SPEC, { type: 'bogus' }));
  assert.equal(existsSync(`${logPath(repo.dir, SPEC)}.lock`), false);
});

test('[R9][E23] latestRunStart is null with none, and the later one with two', (t) => {
  const repo = makeRepo();
  t.after(repo.cleanup);
  repo.write('a', 'a\n').commit('init');
  assert.equal(latestRunStart(repo.dir, SPEC), null);
  appendEvent(repo.dir, SPEC, { type: 'approved' });
  assert.equal(latestRunStart(repo.dir, SPEC), null);
  appendEvent(repo.dir, SPEC, { type: 'run-start', runId: 'one' });
  appendEvent(repo.dir, SPEC, { type: 'approved' });
  appendEvent(repo.dir, SPEC, { type: 'run-start', runId: 'two' });
  assert.equal(latestRunStart(repo.dir, SPEC).runId, 'two');
  assert.equal(latestRunStart(repo.dir, 'docs/other.md'), null);
});
