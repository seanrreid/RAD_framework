// M4c-2 the commands: queue, start at the cap, discard (M4c-2 R4, R5, R6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runRepo, SPEC } from './helpers/runrepo.js';
import { loopRepo, attempt, types as loopTypes, ofType, wsGit } from './helpers/loopfix.js';
import { addRun, capConfig, rawConfig } from './helpers/queuefix.js';
import { readEvents, logPath } from '../src/events.js';

const events = (r) => readEvents(r.repo.dir, SPEC);
const queue = (r, cfg) => r.run(['queue', ...(cfg ? ['--config', cfg] : [])]);
const startWith = (r, cfg) => r.start(cfg ? ['--config', cfg] : []);
const discard = (r, runId, extra = []) => r.run(['discard', '--spec', SPEC, '--run', runId, ...extra]);
const fill = (r, n, spec = SPEC) => { for (let i = 1; i <= n; i++) addRun(r.repo.dir, spec, `run-open-${i}`, 'delivered'); };

// ---- R4: queue ----

test('[R4][E1] an empty repository has an empty queue, with the shipped cap', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const out = queue(r);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.json, { cap: 2, open: [] });
});

test('[R4][E17][E19] queue prints the cap from --config and the open runs oldest first, with their fields', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  addRun(r.repo.dir, SPEC, 'run-1', 'delivered', { head: 'h1' });
  addRun(r.repo.dir, 'docs/other.md', 'run-2', 'delivered', { head: 'h2' });
  const out = queue(r, capConfig(5));
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.cap, 5);
  assert.deepEqual(out.json.open.map((o) => [o.runId, o.spec, o.head]), [['run-1', SPEC, 'h1'], ['run-2', 'docs/other.md', 'h2']]);
  assert.ok(out.json.open.every((o) => typeof o.deliveredAt === 'string'));
});

test('[R4][E3] a bad cap in the config, or an unreadable log, makes queue exit 2 with an error', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  for (const cap of [0, -1, '2', 1.5]) {
    const out = queue(r, capConfig(cap));
    assert.equal(out.status, 2, `cap ${JSON.stringify(cap)}`);
    assert.equal(typeof out.json?.error, 'string');
  }
  assert.equal(queue(r, rawConfig('{ nope')).status, 2);
  fill(r, 1, 'docs/other.md');
  const path = logPath(r.repo.dir, 'docs/other.md');
  writeFileSync(path, `${readFileSync(path, 'utf8')}not json\n`);
  assert.equal(queue(r).status, 2);
});

// ---- R5: start at the cap ----

test('[R5][E1] with no open runs, start behaves as before', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  const out = startWith(r);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'run-start');
});

test('[R5][E6] one below the cap starts, exactly at the cap is queue-full, and a lowered cap refuses', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  fill(r, 1);
  assert.equal(startWith(r).status, 0, 'one open run, cap 2');
  fill(r, 1, 'docs/other.md');
  const atCap = startWith(r);
  assert.equal(atCap.status, 1, atCap.stderr);
  assert.equal(atCap.json.reason, 'queue-full');
  const lowered = startWith(r, capConfig(1));
  assert.equal(lowered.status, 1);
  assert.equal(lowered.json.reason, 'queue-full');
  assert.equal(startWith(r, capConfig(3)).status, 0, 'a higher cap lets it through');
});

test('[R5][E7] the refusal names every open run with its id and spec', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  addRun(r.repo.dir, SPEC, 'run-aaa', 'delivered');
  addRun(r.repo.dir, 'docs/other.md', 'run-bbb', 'delivered');
  const out = startWith(r);
  assert.equal(out.status, 1);
  assert.deepEqual(out.json.open.map((o) => [o.runId, o.spec]), [['run-aaa', SPEC], ['run-bbb', 'docs/other.md']]);
  assert.match(out.json.detail, /run-aaa/);
  assert.match(out.json.detail, /run-bbb/);
});

test('[R5][E8] a full queue appends nothing and makes no workspace, and approve still works', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  fill(r, 2);
  const before = events(r).length;
  const stateBefore = r.repo.state();
  const out = startWith(r);
  assert.equal(out.status, 1, out.stderr);
  assert.equal(events(r).length, before);
  assert.deepEqual(r.repo.state(), stateBefore);
  const approved = r.approve();
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(approved.json.type, 'approved');
});

test('[R5][E12] a damaged log in another spec makes start exit 2 and append nothing', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  fill(r, 1, 'docs/other.md');
  const path = logPath(r.repo.dir, 'docs/other.md');
  writeFileSync(path, `${readFileSync(path, 'utf8')}[]\n`);
  const before = events(r).length;
  const out = startWith(r);
  assert.equal(out.status, 2, out.stdout);
  assert.equal(typeof out.json?.error, 'string');
  assert.equal(events(r).length, before);
});

test('[R5] a bad queueCap in the config makes start exit 2 and append nothing', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  const before = events(r).length;
  assert.equal(startWith(r, capConfig(0)).status, 2);
  assert.equal(events(r).length, before);
});

test('[R5][E9] stopped and in-progress runs do not fill the queue', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  for (const result of ['blocked', 'timeout', 'retries-exhausted']) addRun(r.repo.dir, SPEC, `run-${result}`, result);
  addRun(r.repo.dir, SPEC, 'run-live', null);
  assert.equal(startWith(r, capConfig(1)).status, 0);
});

// ---- R6: discard ----

test('[R6][E13] discarding an open run shrinks the queue and lets start through; a second discard is not-open', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  fill(r, 1);
  const cfg = capConfig(1);
  assert.equal(startWith(r, cfg).json.reason, 'queue-full');
  const out = discard(r, 'run-open-1', ['--reason', 'not what I wanted']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'discarded');
  assert.equal(out.json.runId, 'run-open-1');
  assert.equal(out.json.reason, 'not what I wanted');
  assert.equal(queue(r, cfg).json.open.length, 0);
  assert.equal(startWith(r, cfg).status, 0);
  const again = discard(r, 'run-open-1');
  assert.equal(again.status, 1);
  assert.equal(again.json.reason, 'not-open');
});

test('[R6] the reason is optional and is null when none is given', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  fill(r, 1);
  const out = discard(r, 'run-open-1');
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.reason ?? null, null);
});

test('[R6][E2] a run id with no run-end in the spec\'s log is refused no-run, and nothing is appended', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  fill(r, 1);
  const before = events(r).length;
  const unknown = discard(r, 'run-unknown');
  assert.equal(unknown.status, 1, unknown.stdout);
  assert.equal(unknown.json.reason, 'no-run');
  const other = r.run(['discard', '--spec', 'docs/never.md', '--run', 'run-open-1']);
  assert.equal(other.json.reason, 'no-run');
  assert.equal(events(r).length, before);
});

test('[R6][E14] a stopped run, an in-progress run and an already-landed run are not-open', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  addRun(r.repo.dir, SPEC, 'run-stopped', 'blocked');
  addRun(r.repo.dir, SPEC, 'run-landed', 'delivered', { landed: true });
  addRun(r.repo.dir, SPEC, 'run-live', null);
  const before = events(r).length;
  assert.equal(discard(r, 'run-stopped').json.reason, 'not-open');
  assert.equal(discard(r, 'run-landed').json.reason, 'not-open');
  assert.equal(discard(r, 'run-live').json.reason, 'no-run');
  assert.equal(events(r).length, before);
});

test('[R6] a missing --run or --spec, or an unknown flag, exits 2', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.run(['discard', '--spec', SPEC]).status, 2);
  assert.equal(r.run(['discard', '--run', 'run-x']).status, 2);
  assert.equal(r.run(['discard', '--spec', SPEC, '--run', 'run-x', '--nope']).status, 2);
});

// ---- the real loop ----

test('[R6][E15][E20] a run delivered by the loop shows in the queue; discarding it clears the queue and keeps the workspace', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.equal(ofType(L, 'run-end')[0].result, 'delivered');
  const listed = L.run(['queue']);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(listed.json.open.map((o) => [o.runId, o.spec, o.head]), [[L.runId, SPEC, ofType(L, 'run-end')[0].head]]);
  const out = L.run(['discard', '--spec', SPEC, '--run', L.runId, '--reason', 'test']);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(L.run(['queue']).json.open, []);
  assert.ok(existsSync(join(L.dir(), 'work', '.git')), 'the workspace was removed');
  assert.equal(wsGit(L, 'branch', '--show-current'), `rad/${L.runId}`);
  assert.equal(loopTypes(L).at(-1), 'discarded');
});
