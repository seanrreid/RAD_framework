// M5b rad-run land: eligibility, base, the commit, push, record, no repository code (M5b R1-R10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SPEC } from './helpers/runrepo.js';
import { rawConfig, addRun } from './helpers/queuefix.js';
import { landRepo, commitOf, markerHook, put, sh, OTHER_SPEC, TITLE, EVIDENCE } from './helpers/landfix.js';
import { appendEvent, readEvents, logPath } from '../src/events.js';
import { loopRepo, attempt } from './helpers/loopfix.js';
import { specText } from './helpers/spec.js';
import { landRepoFrom } from './helpers/landreal.js';

const refused = (out, reason) => {
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.reason, reason, out.stdout);
  assert.equal(typeof out.json.detail, 'string');
};
/** Land is refused with `reason` and nothing anywhere changes. */
const refusedUnchanged = (F, run, reason, opts) => {
  const before = F.snap();
  refused(F.land(run, opts), reason);
  assert.deepEqual(F.snap(), before);
};
const landed = (F, spec = SPEC) => readEvents(F.dir, spec).filter((e) => e.type === 'landed');

// ---- R1: which runs ----

test('[R1][E4] a run id with no run-end is refused no-run', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  refusedUnchanged(F, { ...run, runId: 'run-nope' }, 'no-run');
});

test('[R1][E4] a stopped run, a discarded run and an already landed run are refused not-open', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  addRun(F.dir, SPEC, 'run-blocked', 'blocked');
  refusedUnchanged(F, { runId: 'run-blocked', spec: SPEC }, 'not-open');
  const gone = F.deliver();
  appendEvent(F.dir, SPEC, { type: 'discarded', runId: gone.runId, spec: SPEC, reason: null });
  refusedUnchanged(F, gone, 'not-open');
  const run = F.deliver();
  assert.equal(F.land(run).status, 0);
  refusedUnchanged(F, run, 'not-open');
});

// ---- R2: not from a session ----

test('[R2][E5] RAD_RUN_DIR in the environment refuses inside-session and changes nothing', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  refusedUnchanged(F, run, 'inside-session', { env: { RAD_RUN_DIR: '/somewhere' } });
});

// ---- R3: the repository ----

test('[R3][E6] another branch checked out is refused not-on-main', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.git('checkout', '-q', '-b', 'topic');
  refusedUnchanged(F, run, 'not-on-main');
});

test('[R3][E6] a modified or a staged tracked file is refused dirty; an untracked file is not', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.repo.write('frozen/ok.js', 'process.exit(0); // edited\n');
  refusedUnchanged(F, run, 'dirty');
  F.git('add', 'frozen/ok.js');
  refusedUnchanged(F, run, 'dirty');
  F.git('reset', '-q', '--hard');
  put(join(F.dir, 'scratch.txt'), 'untracked\n');
  assert.equal(F.land(run).status, 0);
  assert.ok(existsSync(join(F.dir, 'scratch.txt')));
});

test('[R3][E6] no origin remote is refused no-remote', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.git('remote', 'remove', 'origin');
  refusedUnchanged(F, run, 'no-remote');
});

// ---- R4: the run's workspace and evidence ----

test('[R4][E7] a missing workspace is no-workspace; a moved run branch is head-moved', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const moved = F.deliver();
  put(join(moved.work, 'src/extra.js'), 'x\n');
  sh(moved.work, 'add', '-A');
  sh(moved.work, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '-m', 'late');
  refusedUnchanged(F, moved, 'head-moved');
  const gone = F.deliver();
  rmSync(gone.work, { recursive: true, force: true });
  refusedUnchanged(F, gone, 'no-workspace');
});

test('[R4][E7] missing evidence is no-evidence', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  rmSync(run.evidencePath);
  refusedUnchanged(F, run, 'no-evidence');
});

test('[R4][E19] empty evidence is no-evidence', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver({ evidence: '' });
  refusedUnchanged(F, run, 'no-evidence');
});

// ---- R5: the base ----

test('[R5][E8] main moved on by an unrelated path: lands as one commit on main\'s new tip, keeping both changes', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const tip = F.advanceMain({ 'docs/notes.txt': 'notes\n' });
  const out = F.land(run);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const c = commitOf(F.dir, 'main');
  assert.equal(c.parents, 1);
  assert.equal(F.git('rev-parse', 'main^'), tip);
  assert.equal(F.git('show', 'main:docs/notes.txt'), 'notes');
  assert.equal(F.git('show', 'main:src/app.js'), 'changed by the run');
  assert.equal(F.git('show', 'main:src/new.js'), 'new file');
});

test('[R5][E9] main moved on over a path the run changed is refused main-moved', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.advanceMain({ 'src/app.js': 'someone else\n' });
  refusedUnchanged(F, run, 'main-moved');
});

test('[R5][E9] main moved sideways to a commit that is not a descendant of the snapshot is refused main-moved', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.git('checkout', '-q', '--orphan', 'side');
  F.git('commit', '-q', '--allow-empty', '-m', 'unrelated root');
  F.git('branch', '-f', 'main', 'side');
  F.git('checkout', '-q', 'main');
  refusedUnchanged(F, run, 'main-moved');
});

test('[R5][E10] a run that changed nothing is refused empty', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver({ changes: {} });
  refusedUnchanged(F, run, 'empty');
});

// ---- R6: the commit ----

test('[R6][E1] main at the snapshot: one commit, parent the old tip, tree the run head\'s tree, on main and origin', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const out = F.land(run);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(F.git('rev-list', '--count', `${F.snapshot}..main`), '1');
  assert.equal(commitOf(F.dir, 'main').parents, 1);
  assert.equal(F.git('rev-parse', 'main^'), F.snapshot);
  assert.equal(F.git('rev-parse', 'main^{tree}'), sh(run.work, 'rev-parse', `${run.head}^{tree}`));
  assert.equal(sh(F.originDir, 'rev-parse', 'main'), F.git('rev-parse', 'main'));
  assert.equal(F.git('show', 'main:src/app.js'), 'changed by the run');
});

test('[R6][E2] the message is the spec title, a blank line, then evidence.md byte for byte', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  assert.equal(F.land(run).status, 0);
  assert.equal(commitOf(F.dir, 'main').message, `${TITLE}\n\n${EVIDENCE}`);
  assert.equal(readFileSync(run.evidencePath, 'utf8'), EVIDENCE);
});

test('[R6][E3] author and committer are the repository\'s configured identity', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  F.git('config', 'user.name', 'Maint Ainer');
  F.git('config', 'user.email', 'maint@example.invalid');
  const run = F.deliver();
  assert.equal(F.land(run).status, 0);
  assert.equal(F.git('log', '-1', '--format=%an <%ae>|%cn <%ce>', 'main'), 'Maint Ainer <maint@example.invalid>|Maint Ainer <maint@example.invalid>');
});

test('[R6][E11] no configured identity: exit 2, nothing changed, no commit on any ref', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.git('config', '--unset', 'user.name');
  F.git('config', '--unset', 'user.email');
  F.git('config', 'user.useConfigOnly', 'true');
  const before = F.snap();
  const out = F.land(run);
  assert.equal(out.status, 2, `${out.stdout}${out.stderr}`);
  assert.match(out.stderr, /identity/i);
  assert.deepEqual(F.snap(), before);
});

test('[R6][E20] a spec with no heading gets its path as the subject', (t) => {
  const F = landRepo({ untitled: true });
  t.after(F.cleanup);
  const run = F.deliver();
  assert.equal(F.land(run).status, 0);
  assert.ok(commitOf(F.dir, 'main').message.startsWith(`${SPEC}\n\n`));
});

// ---- R7: push ----

test('[R7][E12] origin moved on: push-failed, local state unchanged, no event; after updating, re-running lands', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const other = join(F.originDir, '..', `rad-m5b-other-${Date.now()}`);
  sh(F.originDir, 'clone', '-q', F.originDir, other);
  t.after(() => rmSync(other, { recursive: true, force: true }));
  put(join(other, 'elsewhere.txt'), 'e\n');
  sh(other, 'add', '-A');
  sh(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-q', '-m', 'remote moves');
  sh(other, 'push', '-q', 'origin', 'main');
  const before = F.snap();
  const out = F.land(run);
  refused(out, 'push-failed');
  assert.deepEqual(F.snap(), before);
  assert.equal(landed(F).length, 0);
  F.git('pull', '-q', '--ff-only', 'origin', 'main');
  assert.equal(F.land(run).status, 0);
  assert.equal(landed(F).length, 1);
});

test('[R7][E13] origin rejects the push: push-failed with the message, one attempt, state unchanged', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const counter = join(F.originDir, 'attempts.txt');
  put(join(F.originDir, 'hooks', 'pre-receive'), `#!/bin/sh\necho attempt >> '${counter}'\necho 'nope: policy says no' >&2\nexit 1\n`, 0o755);
  const before = F.snap();
  const out = F.land(run);
  refused(out, 'push-failed');
  assert.match(out.json.detail, /policy says no/);
  assert.equal(readFileSync(counter, 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(F.snap(), before);
});

// ---- R8: record ----

test('[R8][E1] after landing, the working tree is at the new commit, a landed event names the run, and the queue is empty', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const out = F.land(run);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const sha = F.git('rev-parse', 'main');
  assert.equal(readFileSync(join(F.dir, 'src/app.js'), 'utf8'), 'changed by the run\n');
  assert.equal(F.git('status', '--porcelain', '--untracked-files=no'), '');
  const events = landed(F);
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].runId, events[0].spec, events[0].commit], [run.runId, SPEC, sha]);
  assert.equal(out.json.type, 'landed');
  assert.equal(out.json.commit, sha);
  assert.deepEqual(F.run(['queue', '--config', F.configPath]).json.open, []);
});

test('[R8][E17] landing one of two open runs leaves the other open', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const a = F.deliver();
  const b = F.deliver({ spec: OTHER_SPEC, changes: { 'src/second.js': 'two\n' } });
  assert.equal(F.land(a).status, 0);
  assert.deepEqual(F.run(['queue', '--config', F.configPath]).json.open.map((o) => o.runId), [b.runId]);
});

// ---- R9: no repository code ----

const HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge', 'pre-push', 'reference-transaction', 'post-checkout', 'post-rewrite'];

test('[R9][E14] no hook in the repository, in a core.hooksPath directory or in the run workspace runs during a land', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const marker = join(F.originDir, '..', `rad-m5b-marker-${Date.now()}`);
  t.after(() => rmSync(marker, { force: true }));
  const pathDir = join(F.originDir, '..', `rad-m5b-hooks-${Date.now()}`);
  t.after(() => rmSync(pathDir, { recursive: true, force: true }));
  for (const name of HOOKS) {
    markerHook(join(F.dir, '.git', 'hooks'), name, marker);
    markerHook(join(run.work, '.git', 'hooks'), name, marker);
    markerHook(pathDir, name, marker);
  }
  F.git('config', 'core.hooksPath', pathDir);
  const out = F.land(run);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, 'utf8') : '');
});

// ---- R10: exit codes, usage, damage ----

test('[R10][E15] a damaged event log exits 2 and changes nothing', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  appendEvent(F.dir, OTHER_SPEC, { type: 'approved' });
  writeFileSync(logPath(F.dir, OTHER_SPEC), 'not json\n');
  const before = F.snap();
  const out = F.land(run);
  assert.equal(out.status, 2, `${out.stdout}${out.stderr}`);
  assert.match(out.stderr, /log|json/i);
  assert.deepEqual(F.snap(), before);
});

test('[R10][E15] a config without a readable runsRoot exits 2 and changes nothing', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const before = F.snap();
  const noRoot = F.land(run, { config: rawConfig({}) });
  assert.equal(noRoot.status, 2);
  assert.match(noRoot.stderr, /runsRoot/);
  assert.equal(F.land(run, { config: rawConfig('{') }).status, 2);
  assert.deepEqual(F.snap(), before);
});

test('[R10][E18] --run and --spec are required: usage error, exit 2', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const noRun = F.run(['land', '--spec', SPEC, '--config', F.configPath]);
  assert.equal(noRun.status, 2);
  assert.match(noRun.stderr, /--run is required/);
  const noSpec = F.run(['land', '--run', 'run-1', '--config', F.configPath]);
  assert.equal(noSpec.status, 2);
  assert.match(noSpec.stderr, /--spec is required/);
});

test('[R10][E18] a refusal exits 1 and prints its reason; a success exits 0 and prints the landed event', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  F.git('checkout', '-q', '-b', 'topic');
  const no = F.land(run);
  assert.equal(no.status, 1);
  assert.equal(no.json.reason, 'not-on-main');
  F.git('checkout', '-q', 'main');
  const yes = F.land(run);
  assert.equal(yes.status, 0);
  assert.equal(yes.json.type, 'landed');
  assert.equal(yes.json.runId, run.runId);
});

test('[R10][E16] a real delivered run lands: one commit whose body is its evidence.md, on origin, queue empty', (t) => {
  const L = loopRepo([attempt()], { runRepoOpts: { text: `# ${TITLE}\n${specText({ checks: ['node frozen/check.js'] })}` } });
  t.after(L.cleanup);
  const F = landRepoFrom(L);
  t.after(F.cleanup);
  assert.equal(L.loop().status, 0);
  const evidence = readFileSync(join(L.dir(), 'evidence.md'), 'utf8');
  const out = L.run(['land', '--spec', SPEC, '--run', L.runId, '--config', L.configPath]);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(commitOf(L.repo.dir, 'main').message, `${TITLE}\n\n${evidence}`);
  assert.equal(sh(F.originDir, 'rev-parse', 'main'), L.repo.git('rev-parse', 'main'));
  assert.deepEqual(L.run(['queue', '--config', L.configPath]).json.open, []);
});
