// The cleanup command: `rad-run clean` removes the workspaces and session transcripts of landed and discarded runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { landRepo, put, OTHER_SPEC } from './helpers/landfix.js';
import { rawConfig } from './helpers/queuefix.js';
import { makeTmp } from './helpers/gitrepo.js';
import { SPEC } from './helpers/runrepo.js';
import { appendEvent, logPath } from '../src/events.js';
import { runDir } from '../src/launch.js';

/** Claude Code keeps a session's own transcript in a project folder named after the workspace path. */
const projectDir = (home, work) => join(home, '.claude', 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));

function setup(t) {
  const L = landRepo();
  const home = makeTmp('rad-clean-home-');
  t.after(() => { L.cleanup(); rmSync(home, { recursive: true, force: true }); });
  return { L, home };
}

const clean = (L, home, { extra = [], env = {}, config = L.configPath } = {}) =>
  L.run(['clean', '--config', config, ...extra], { env: { HOME: home, ...env } });

const discard = (L, run) => L.run(['discard', '--spec', run.spec, '--run', run.runId]);
const land = (L, run) => appendEvent(L.dir, run.spec, { type: 'landed', runId: run.runId, spec: run.spec, commit: 'c0ffee' });
const start = (L, runId) => appendEvent(L.dir, SPEC, { type: 'run-start', runId, spec: SPEC, snapshot: L.snapshot, fingerprint: 'f', size: 'normal' });
const NOT_A_COMMAND = /unknown or missing command/;

/** Give a run a recorded session: stream files in its folder and Claude's own transcript under `home`. */
function addSession(L, home, run, sessionId) {
  appendEvent(L.dir, run.spec, { type: 'session-end', runId: run.runId, attempt: 1, sessionId, outcome: 'completed' });
  put(join(run.base, 'stream.jsonl'), '{"type":"result"}\n');
  put(join(run.base, 'stderr.txt'), '');
  const transcript = join(projectDir(home, run.work), `${sessionId}.jsonl`);
  put(transcript, '{"type":"user"}\n');
  return transcript;
}

/** A run that ended without being delivered, with a folder on disk. */
function stopped(L, runId) {
  start(L, runId);
  appendEvent(L.dir, SPEC, { type: 'run-end', runId, result: 'blocked', reason: 'x', attempts: 1, head: null });
  const base = runDir(L.dir, runId, L.runsRoot);
  put(join(base, 'work', 'file.txt'), 'x');
  return base;
}

// ---- R1: which runs are cleaned ----

test('[R1][E1] a landed and a discarded run are removed; open, stopped and unfinished runs are kept', (t) => {
  const { L, home } = setup(t);
  const landed = L.deliver();
  const discarded = L.deliver({ spec: OTHER_SPEC });
  const open = L.deliver();
  const blocked = stopped(L, 'run-stopped');
  start(L, 'run-live');
  const live = runDir(L.dir, 'run-live', L.runsRoot);
  put(join(live, 'work', 'file.txt'), 'x');
  land(L, landed);
  assert.equal(discard(L, discarded).status, 0);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(landed.base), false);
  assert.equal(existsSync(discarded.base), false);
  assert.equal(existsSync(join(open.base, 'work', '.git')), true);
  assert.equal(existsSync(join(blocked, 'work', 'file.txt')), true);
  assert.equal(existsSync(join(live, 'work', 'file.txt')), true);
  assert.deepEqual(L.run(['queue']).json.open.map((o) => o.runId), [open.runId]);
});

test('[R1][E2] {empty} a repository with no runs at all cleans nothing and succeeds', (t) => {
  const { L, home } = setup(t);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.json.cleaned, []);
});

test('[R1][E3] {missing} a closed run whose folder is already gone is not an error and is not listed', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  rmSync(run.base, { recursive: true, force: true });
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.json.cleaned, []);
});

test('[R1][E4] running clean again after it has cleaned changes nothing and lists nothing', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  assert.equal(clean(L, home).json.cleaned.length, 1);
  const again = clean(L, home);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(again.json.cleaned, []);
});

test('[R1][E5] a run landed by the real land command is cleaned and its commit stays on main and origin', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  const landed = L.land(run);
  assert.equal(landed.status, 0, landed.stderr);
  const main = L.git('rev-parse', 'main');
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(run.base), false);
  assert.equal(L.git('rev-parse', 'main'), main);
  assert.equal(L.git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0], main);
});

// ---- R2: a human's command ----

test('[R2][E6] inside a model session clean refuses inside-session and removes nothing', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  const before = L.snap();
  const out = clean(L, home, { env: { RAD_RUN_DIR: '/tmp/some-run' } });
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'inside-session');
  assert.equal(existsSync(join(run.base, 'work', '.git')), true);
  assert.deepEqual(L.snap(), before);
});

// ---- R3: transcripts ----

test('[R3][E7] a cleaned run\'s stream files and Claude transcript go; other sessions\' transcripts stay', (t) => {
  const { L, home } = setup(t);
  const gone = L.deliver();
  const kept = L.deliver();
  const goneTranscript = addSession(L, home, gone, 'sess-gone');
  const keptTranscript = addSession(L, home, kept, 'sess-kept');
  const stranger = join(projectDir(home, gone.work), 'sess-unrelated.jsonl');
  put(stranger, '{}\n');
  land(L, gone);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(join(gone.base, 'stream.jsonl')), false);
  assert.equal(existsSync(goneTranscript), false);
  assert.equal(existsSync(stranger), true, 'a session this run never recorded is not ours to remove');
  assert.equal(existsSync(keptTranscript), true);
  assert.equal(existsSync(join(kept.base, 'stream.jsonl')), true);
  assert.equal(out.json.cleaned[0].transcripts, 1);
});

test('[R3][E8] {zero} a closed run with no recorded session removes no Claude transcript', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  const other = L.deliver();
  const bystander = addSession(L, home, other, 'sess-other');
  land(L, run);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.cleaned[0].transcripts, 0);
  assert.equal(existsSync(bystander), true);
  assert.equal(existsSync(run.base), false);
});

test('[R3][E9] {missing} a recorded session whose Claude transcript is absent is not an error', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  appendEvent(L.dir, run.spec, { type: 'session-end', runId: run.runId, attempt: 1, sessionId: 'sess-nowhere', outcome: 'completed' });
  land(L, run);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(run.base), false);
  assert.equal(out.json.cleaned[0].transcripts, 0);
});

// ---- R4: containment ----

test('[R4][E10] a link inside a run\'s folder is removed, never followed', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  const outside = makeTmp('rad-clean-outside-');
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  put(join(outside, 'precious.txt'), 'keep');
  symlinkSync(outside, join(run.base, 'work', 'link'));
  land(L, run);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(run.base), false);
  assert.equal(readFileSync(join(outside, 'precious.txt'), 'utf8'), 'keep');
});

test('[R4][E11] a run id that would leave the runs folder is skipped, named, and nothing outside is removed', (t) => {
  const { L, home } = setup(t);
  const victim = makeTmp('rad-clean-victim-');
  t.after(() => rmSync(victim, { recursive: true, force: true }));
  put(join(victim, 'precious.txt'), 'keep');
  const hostile = `../../${basename(victim)}`;
  assert.equal(join(dirname(runDir(L.dir, 'x', L.runsRoot)), hostile), join(dirname(L.runsRoot), basename(victim)), 'the fixture escapes');
  start(L, hostile);
  appendEvent(L.dir, SPEC, { type: 'run-end', runId: hostile, result: 'delivered', reason: null, attempts: 1, head: 'h' });
  appendEvent(L.dir, SPEC, { type: 'discarded', runId: hostile, spec: SPEC, reason: null });
  const real = L.deliver();
  land(L, real);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(readFileSync(join(victim, 'precious.txt'), 'utf8'), 'keep');
  assert.deepEqual(out.json.skipped.map((s) => [s.runId, s.reason]), [[hostile, 'unsafe-run-id']]);
  assert.equal(existsSync(real.base), false, 'a safe run is still cleaned');
});

test('[R4][E12] the repository, its branches, origin and the runs root itself are left as they were', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  const open = L.deliver();
  put(join(L.runsRoot, 'unrelated', 'note.txt'), 'keep');
  land(L, run);
  const refs = L.snap().refs;
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(L.snap().refs, refs);
  assert.equal(readFileSync(join(L.runsRoot, 'unrelated', 'note.txt'), 'utf8'), 'keep');
  assert.equal(existsSync(L.runsRoot), true);
  assert.equal(existsSync(open.work), true);
  assert.equal(existsSync(run.base), false);
});

// ---- R5: no records change ----

test('[R5][E13] clean appends no event and changes no ref, file or remote', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  const before = L.snap();
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(run.base), false);
  assert.deepEqual(L.snap(), before);
  assert.equal(existsSync(logPath(L.dir, run.spec)), true);
});

// ---- R6: the report ----

test('[R6][E14] the report lists each cleaned run with its spec, how it closed, its folder and a transcript count', (t) => {
  const { L, home } = setup(t);
  const landed = L.deliver();
  const discarded = L.deliver({ spec: OTHER_SPEC });
  addSession(L, home, discarded, 'sess-d');
  land(L, landed);
  discard(L, discarded);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  const byId = Object.fromEntries(out.json.cleaned.map((c) => [c.runId, c]));
  assert.equal(out.json.cleaned.length, 2);
  assert.deepEqual(byId[landed.runId], { runId: landed.runId, spec: landed.spec, state: 'landed', directory: landed.base, transcripts: 0 });
  assert.deepEqual(byId[discarded.runId], { runId: discarded.runId, spec: OTHER_SPEC, state: 'discarded', directory: discarded.base, transcripts: 1 });
  assert.deepEqual(out.json.skipped, []);
});

// ---- R7: failures ----

test('[R7][E15] a damaged event log makes clean exit 2 and remove nothing, even for runs in healthy logs', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  const broken = L.deliver({ spec: OTHER_SPEC });
  const path = logPath(L.dir, OTHER_SPEC);
  writeFileSync(path, `${readFileSync(path, 'utf8')}not json\n`);
  const out = clean(L, home);
  assert.equal(out.status, 2, out.stdout);
  assert.equal(typeof out.json?.error, 'string');
  assert.doesNotMatch(out.json.error, NOT_A_COMMAND);
  assert.match(out.json.error, /line \d+/);
  assert.equal(existsSync(join(run.base, 'work', '.git')), true);
  assert.equal(existsSync(broken.base), true);
});

test('[R7][E16] {missing} {non-array} an unreadable config, or one without a usable runsRoot, exits 2 and removes nothing', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  const bad = [
    join(makeTmp('rad-clean-nocfg-'), 'absent.json'),
    rawConfig('{ nope'),
    rawConfig({}),
    rawConfig('[]'),
    rawConfig({ runsRoot: [L.runsRoot] }),
    rawConfig({ runsRoot: 'relative/path' }),
  ];
  for (const config of bad) {
    const out = clean(L, home, { config });
    assert.equal(out.status, 2, config);
    assert.equal(typeof out.json?.error, 'string');
    assert.doesNotMatch(out.json.error, NOT_A_COMMAND);
    assert.equal(existsSync(join(run.base, 'work', '.git')), true);
  }
  assert.equal(clean(L, home).status, 0, 'the same run is cleaned once the config is good');
  assert.equal(existsSync(run.base), false);
});

// ---- R8: the command line ----

test('[R8][E17] clean takes no --spec or --run and rejects unknown arguments with exit 2 and the usage text', (t) => {
  const { L, home } = setup(t);
  const run = L.deliver();
  land(L, run);
  for (const extra of [['--spec', SPEC], ['--run', run.runId], ['--nope'], ['stray']]) {
    const out = clean(L, home, { extra });
    assert.equal(out.status, 2, JSON.stringify(extra));
    assert.match(out.stderr, /rad-run clean/);
    assert.doesNotMatch(out.stderr, NOT_A_COMMAND);
  }
  const noValue = L.run(['clean', '--config'], { env: { HOME: home } });
  assert.equal(noValue.status, 2);
  assert.match(noValue.stderr, /requires a value/);
  assert.equal(existsSync(join(run.base, 'work', '.git')), true, 'a usage error removes nothing');
  assert.equal(clean(L, home).status, 0);
});

// ---- R9: finished drafts ----

/** A draft folder as `rad-run draft` leaves it; `state` is written as given (a string is written raw), null writes none. */
function makeDraft(L, home, draftId, state, { project = true } = {}) {
  const dir = runDir(L.dir, join('drafts', draftId), L.runsRoot);
  put(join(dir, 'work', 'spec.md'), '# draft\n');
  put(join(dir, 'stream.jsonl'), '{"type":"result"}\n');
  if (state !== null) put(join(dir, 'state.json'), typeof state === 'string' ? state : JSON.stringify(state));
  const proj = projectDir(home, join(dir, 'work'));
  if (project) put(join(proj, 'sess-x.jsonl'), '{"type":"user"}\n');
  return { dir, proj };
}

test('[R9][E18] a finished draft and its transcripts go; running and waiting drafts stay', (t) => {
  const { L, home } = setup(t);
  const done = makeDraft(L, home, 'draft-0000000a', { draftId: 'draft-0000000a', pending: false });
  const waiting = makeDraft(L, home, 'draft-0000000b', { draftId: 'draft-0000000b', pending: true, sessionId: 's' });
  const running = makeDraft(L, home, 'draft-0000000c', null);
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(done.dir), false);
  assert.equal(existsSync(done.proj), false);
  for (const kept of [waiting, running]) {
    assert.equal(existsSync(join(kept.dir, 'work', 'spec.md')), true);
    assert.equal(existsSync(join(kept.proj, 'sess-x.jsonl')), true);
  }
  assert.deepEqual(out.json.drafts, [{ draftId: 'draft-0000000a', directory: done.dir, transcripts: true }]);
  assert.deepEqual(out.json.skipped, []);
});

test('[R9][E19] {missing} a finished draft with no transcript folder is still removed', (t) => {
  const { L, home } = setup(t);
  const done = makeDraft(L, home, 'draft-0000000d', { pending: false }, { project: false });
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(existsSync(done.dir), false);
  assert.deepEqual(out.json.drafts, [{ draftId: 'draft-0000000d', directory: done.dir, transcripts: false }]);
});

test('[R9][E20] {non-array} unreadable drafts and non-draft folders are kept; the rest are still cleaned', (t) => {
  const { L, home } = setup(t);
  const garbled = makeDraft(L, home, 'draft-0000000e', '{ nope');
  const listed = makeDraft(L, home, 'draft-0000000f', '[]');
  const notes = runDir(L.dir, join('drafts', 'notes'), L.runsRoot);
  put(join(notes, 'state.json'), JSON.stringify({ pending: false }));
  const done = makeDraft(L, home, 'draft-00000010', { pending: false });
  const out = clean(L, home);
  assert.equal(out.status, 0, out.stderr);
  for (const kept of [garbled, listed]) assert.equal(existsSync(join(kept.dir, 'state.json')), true);
  assert.equal(existsSync(join(notes, 'state.json')), true);
  assert.equal(existsSync(done.dir), false);
  const skipped = out.json.skipped.map((s) => [s.draftId, s.reason]).sort();
  assert.deepEqual(skipped, [['draft-0000000e', 'unreadable-draft'], ['draft-0000000f', 'unreadable-draft']]);
  assert.deepEqual(out.json.drafts.map((d) => d.draftId), ['draft-00000010']);
});
