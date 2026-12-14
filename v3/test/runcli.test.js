// M3 rad-run approve/start (M3 R6-R11; PRD R7-R9, R27, R28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRepo, runCli, SPEC, GREEN_CHECK, RED_CHECK } from './helpers/runrepo.js';
import { specText } from './helpers/spec.js';
import { makeTmp } from './helpers/gitrepo.js';
import { specFingerprint } from '../src/fingerprint.js';
import { readEvents, logPath, latestRunStart } from '../src/events.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BAD_LINT = { citeRule: 'R9' }; // a check citing a rule that does not exist fails static lint
const events = (r) => readEvents(r.repo.dir, SPEC);
const logFile = (r) => logPath(r.repo.dir, SPEC);

/** Rewrite the spec with a different Rules sentence and commit it. */
function reword(r) {
  r.repo.write(SPEC, specText({ checks: [RED_CHECK] }).replace('SHALL behave.', 'SHALL behave differently.'));
  return r.repo.commit('reword');
}

// ---- approve (R6) ----

test('[R6] approve records the fingerprint, commit, size and who approved, and prints the event', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const head = r.repo.git('rev-parse', 'HEAD');
  const out = r.approve();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'approved');
  assert.equal(out.json.spec, SPEC);
  assert.equal(out.json.commit, head);
  assert.equal(out.json.fingerprint, specFingerprint(r.repo.dir, head, SPEC));
  assert.equal(out.json.size, 'normal');
  assert.equal(out.json.by, 'rad-test');
  assert.deepEqual(events(r).map((e) => e.type), ['approved']);
});

test('[R6] approve --ref reads the spec at that commit, not at HEAD', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const first = r.repo.git('rev-parse', 'HEAD');
  reword(r);
  const out = r.approve(['--ref', first]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.commit, first);
  assert.equal(out.json.fingerprint, specFingerprint(r.repo.dir, first, SPEC));
});

test('[R6][E10] approve on a spec that fails static lint is refused spec-lint and appends nothing', (t) => {
  const r = runRepo({ specOpts: BAD_LINT });
  t.after(r.cleanup);
  const out = r.approve();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'spec-lint');
  assert.equal(existsSync(logFile(r)), false);
});

test('[R6][E11] approving the same fingerprint twice appends one event and both succeed', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  const again = r.approve();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(events(r).length, 1);
});

test('[R6] a changed spec is a new fingerprint and gets its own approval', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  reword(r);
  assert.equal(r.approve().status, 0);
  assert.equal(events(r).length, 2);
  assert.notEqual(events(r)[0].fingerprint, events(r)[1].fingerprint);
});

// ---- start: lint stages (R7) ----

test('[R7][E16] start refuses spec-lint when static lint fails, even with an approval on file', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  r.repo.write(SPEC, specText({ checks: [RED_CHECK], ...BAD_LINT }));
  r.repo.commit('break lint');
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'spec-lint');
  assert.equal(events(r).length, 1);
});

test('[R7][E17] start refuses exec-lint when a check already passes pre-change, and appends nothing', (t) => {
  const r = runRepo({ specOpts: { checks: [GREEN_CHECK] } });
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'exec-lint');
  assert.deepEqual(events(r).map((e) => e.type), ['approved']);
});

test('[R7] the executing stage runs for a small spec too', (t) => {
  const r = runRepo({ specOpts: { scope: 'src/app.js', checks: [GREEN_CHECK] } });
  t.after(r.cleanup);
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'exec-lint');
});

test('[R7][E18] start leaves no temporary checkout or home behind on success or refusal', (t) => {
  const ok = runRepo();
  const refused = runRepo({ specOpts: { checks: [GREEN_CHECK] } });
  t.after(ok.cleanup);
  t.after(refused.cleanup);
  ok.approve();
  refused.approve();
  assert.equal(ok.start().status, 0);
  assert.equal(refused.start().status, 1);
  assert.deepEqual(readdirSync(ok.tmp), []);
  assert.deepEqual(readdirSync(refused.tmp), []);
});

// ---- start: approval (R8) ----

test('[R8][E13] a normal spec never approved is refused not-approved', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'not-approved');
  assert.equal(existsSync(logFile(r)), false);
});

test('[R8][E2] a missing log is the same as no approval', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(existsSync(logFile(r)), false);
  assert.equal(r.start().json.reason, 'not-approved');
});

test('[R8][E12] a spec changed after approval is refused stale-approval', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  reword(r);
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'stale-approval');
  assert.equal(events(r).length, 1);
});

test('[R8][E12] a Frozen file changed after approval is refused stale-approval', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve().status, 0);
  r.repo.write('frozen/ok.js', 'process.exit(0); // edited\n').commit('edit frozen');
  const out = r.start();
  assert.equal(out.status, 1, out.stderr);
  assert.equal(out.json.reason, 'stale-approval');
});

test('[R8] an approval for an older fingerprint does not block a newer approved one', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  reword(r);
  r.approve();
  assert.equal(r.start().status, 0);
});

test('[R8][E15] a small spec starts with no approval and records the event', (t) => {
  const r = runRepo({ specOpts: { scope: 'src/app.js' } });
  t.after(r.cleanup);
  const out = r.start();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'run-start');
  assert.equal(out.json.size, 'small');
  assert.deepEqual(events(r).map((e) => e.type), ['run-start']);
});

// ---- start: snapshot (R9) ----

test('[R9][E14] approve then start records a run-start event for the snapshot commit', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const head = r.repo.git('rev-parse', 'HEAD');
  const approved = r.approve();
  const before = r.repo.state();
  const out = r.start();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.type, 'run-start');
  assert.equal(typeof out.json.runId, 'string');
  assert.ok(out.json.runId.length > 0);
  assert.equal(out.json.spec, SPEC);
  assert.equal(out.json.snapshot, head);
  assert.equal(out.json.fingerprint, approved.json.fingerprint);
  assert.equal(out.json.size, 'normal');
  assert.deepEqual(events(r).map((e) => e.type), ['approved', 'run-start']);
  assert.deepEqual(r.repo.state(), before, 'start must not create branches or touch the tree');
  assert.equal(latestRunStart(r.repo.dir, SPEC).runId, out.json.runId);
});

test('[R9][E22] starting twice on one approval gives two events with different run ids', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  const a = r.start();
  const b = r.start();
  assert.equal(a.status, 0);
  assert.equal(b.status, 0);
  assert.notEqual(a.json.runId, b.json.runId);
  assert.equal(events(r).filter((e) => e.type === 'run-start').length, 2);
  assert.equal(latestRunStart(r.repo.dir, SPEC).runId, b.json.runId);
});

test('[R9] start --ref snapshots that commit', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const first = r.repo.git('rev-parse', 'HEAD');
  r.approve();
  reword(r);
  const out = r.start(['--ref', first]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.snapshot, first);
});

// ---- exit codes and safety (R10, R11) ----

test('[R10] v3/bin/rad-run is committed mode 100755', () => {
  const out = execFileSync('git', ['ls-files', '-s', 'v3/bin/rad-run'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.match(out, /^100755 /, `got: ${out.trim() || '(not tracked)'}`);
});

test('[R10][E1] no arguments, an unknown subcommand, a missing or empty --spec all exit 2 with a JSON error', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  for (const args of [[], ['bogus'], ['approve'], ['start'], ['approve', '--spec', ''], ['start', '--spec', '   '],
    ['approve', '--spec', SPEC, '--nope']]) {
    const out = r.run(args);
    assert.equal(out.status, 2, `args ${JSON.stringify(args)}: ${out.stdout}`);
    assert.equal(typeof out.json?.error, 'string', `args ${JSON.stringify(args)}`);
  }
  assert.equal(existsSync(logFile(r)), false);
});

test('[R10][E24] an unknown ref, or a spec absent at that commit, exits 2', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  assert.equal(r.approve(['--ref', 'no-such-ref']).status, 2);
  assert.equal(r.start(['--ref', 'no-such-ref']).status, 2);
  assert.equal(r.run(['approve', '--spec', 'missing.md']).status, 2);
  assert.equal(r.run(['start', '--spec', 'missing.md']).status, 2);
  assert.equal(existsSync(logFile(r)), false);
});

test('[R10][E25] git not runnable exits 2, never 0', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const emptyBin = makeTmp('rad-m3-nobin-');
  const out = r.run(['approve', '--spec', SPEC], { env: { PATH: emptyBin } });
  assert.equal(out.status, 2, out.stdout);
  assert.equal(typeof out.json?.error, 'string');
});

test('[R10][E19] a damaged log exits 2 for approve and start, and is left exactly as found', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.approve();
  r.start();
  const path = logFile(r);
  const [first, ...rest] = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  writeFileSync(path, [JSON.stringify({ ...JSON.parse(first), fingerprint: 'tampered' }), ...rest].join('\n') + '\n');
  const damaged = readFileSync(path, 'utf8');
  assert.equal(r.approve().status, 2);
  assert.equal(r.start().status, 2);
  assert.equal(readFileSync(path, 'utf8'), damaged);
});

test('[R10][E21] a held lock exits 2 and nothing is written', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const lock = `${logFile(r)}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, 'held');
  assert.equal(r.approve().status, 2);
  assert.equal(existsSync(logFile(r)), false);
  assert.equal(readFileSync(lock, 'utf8'), 'held');
});

test('[R11][E26] refused and failed commands change nothing, not even the log', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const before = r.repo.state();
  r.start(); // not-approved
  r.approve(['--ref', 'no-such-ref']); // error
  r.run(['start']); // usage
  assert.deepEqual(r.repo.state(), before);
  assert.equal(existsSync(logFile(r)), false);

  r.approve();
  const logBefore = readFileSync(logFile(r), 'utf8');
  reword(r);
  const after = r.repo.state();
  r.start(); // stale-approval
  assert.deepEqual(r.repo.state(), after);
  assert.equal(readFileSync(logFile(r), 'utf8'), logBefore);
});

test('[R11][E26] a successful approve or start changes only the log', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  const before = r.repo.state();
  assert.equal(r.approve().status, 0);
  assert.equal(r.start().status, 0);
  assert.deepEqual(r.repo.state(), before);
  assert.equal(r.repo.git('status', '--porcelain'), '');
});

test('[R11] an uncommitted edit in the working tree is neither read nor touched', (t) => {
  const r = runRepo();
  t.after(r.cleanup);
  r.repo.write(SPEC, 'uncommitted garbage\n');
  const before = readFileSync(`${r.repo.dir}/${SPEC}`, 'utf8');
  assert.equal(r.approve().status, 0);
  assert.equal(readFileSync(`${r.repo.dir}/${SPEC}`, 'utf8'), before);
});
