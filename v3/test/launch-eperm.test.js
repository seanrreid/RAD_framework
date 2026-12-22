// The launcher must record how a session ended even when macOS answers EPERM to the signal for its process group.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watch } from '../src/launch.js';
import { makeTmp } from './helpers/gitrepo.js';

const LIMIT = { timeout: 15000 };
const LONG = 'setTimeout(() => {}, 12000)'; // ends by itself, so a failing test leaves nothing behind
const FAR_CEILING_MS = 60000;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Make every process-group signal fail with EPERM. `deliver` says which signals still reach the group first. */
function failGroupSignals(t, deliver = () => true) {
  const real = process.kill;
  const sent = [];
  process.kill = (pid, signal) => {
    if (pid >= 0) return real.call(process, pid, signal);
    sent.push(signal);
    if (deliver(signal)) { try { real.call(process, pid, signal); } catch { /* the group is already gone */ } }
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' });
  };
  t.after(() => { process.kill = real; });
  return sent;
}

/** Watch a node one-liner as if it were the session. */
function session(source, { ceilingMs = FAR_CEILING_MS, blocked = null } = {}) {
  const dir = makeTmp('rad-eperm-');
  const blockedFile = join(dir, 'blocked.json');
  if (blocked) writeFileSync(blockedFile, JSON.stringify({ reason: blocked, at: new Date().toISOString() }));
  const lines = [];
  return watch({
    command: process.execPath, args: ['-e', source], cwd: dir, env: process.env, ceilingMs, blockedFile, onLine: (l) => lines.push(l),
  }).then((w) => ({ ...w, lines }));
}

test('[R1][E2] a session that exits by itself is reported with its exit code and output', LIMIT, async (t) => {
  failGroupSignals(t);
  const w = await session('console.log("one"); process.exitCode = 3');
  assert.deepEqual([w.exitCode, w.stdout, w.lines, w.blocked, w.timedOut], [3, 'one\n', ['one'], null, false]);
});

test('[R1][E1] a session that prints nothing and exits 0 is reported as such', LIMIT, async (t) => {
  failGroupSignals(t);
  const w = await session('');
  assert.deepEqual([w.exitCode, w.stdout, w.blocked, w.timedOut], [0, '', null, false]);
});

test('[R1] a blocked session is reported with its reason', LIMIT, async (t) => {
  failGroupSignals(t);
  const w = await session(LONG, { blocked: 'cannot proceed' });
  assert.equal(w.blocked, 'cannot proceed');
  assert.equal(w.timedOut, false);
});

test('[R1] a session past its ceiling is reported as timed out', LIMIT, async (t) => {
  failGroupSignals(t);
  const w = await session(LONG, { ceilingMs: 300 });
  assert.equal(w.timedOut, true);
  assert.equal(w.blocked, null);
});

test('[R2] the failed signal is noted after the session\'s own stderr', LIMIT, async (t) => {
  failGroupSignals(t);
  const w = await session('process.stderr.write("own words\\n")');
  assert.match(w.stderr, /^own words\n[^\n]*SIGKILL[^\n]*EPERM/);
});

test('[R3][E3] a session the stop signal did not reach is killed after the grace period', LIMIT, async (t) => {
  const sent = failGroupSignals(t, (signal) => signal === 'SIGKILL');
  const w = await session(`console.log(process.pid); ${LONG}`, { ceilingMs: 500 });
  assert.equal(w.timedOut, true);
  assert.equal(sent[0], 'SIGTERM');
  assert.equal(sent.at(-1), 'SIGKILL');
  const pid = Number(w.lines[0]);
  assert.ok(pid > 0, 'the session did not report its pid');
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 40));
  assert.equal(alive(pid), false, 'the session is still running');
});
