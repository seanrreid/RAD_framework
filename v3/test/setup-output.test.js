// A failing setup command carries the last 600 characters of its combined output, like a failed check does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attempt, loopRepo, types, CHECK_JS } from './helpers/loopfix.js';
import { runSetup, SETUP_PATH } from '../src/setup.js';

const run = (commands) => {
  const cwd = mkdtempSync(join(tmpdir(), 'setup-output-'));
  try {
    return runSetup({ ok: true, commands }, { cwd, env: { PATH: process.env.PATH } });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

test('[R1] a failing command carries its output; command and exit status stay as they were', () => {
  const command = 'echo installing; echo boom >&2; exit 7';
  const bad = run([command]);
  assert.equal(bad.reason, 'setup-failed');
  assert.equal(bad.command, command);
  assert.equal(bad.exit, 7);
  assert.ok(bad.detail.includes(JSON.stringify(command)) && bad.detail.includes('7'), bad.detail);
  assert.ok(bad.output.includes('installing') && bad.output.includes('boom'), `output: ${bad.output}`);
  assert.ok(bad.detail.includes('installing') && bad.detail.includes('boom'), `detail lacks the output: ${bad.detail}`);
});

test('[R2] only the last 600 characters of the output are kept', () => {
  const bad = run(['node -e "process.stderr.write(\'a\'.repeat(1000) + \'END\')"; exit 3']);
  assert.equal(bad.exit, 3);
  assert.equal(bad.output.length, 600);
  assert.ok(bad.output.endsWith('END'));
  const short = run(['echo short; exit 2']);
  assert.equal(short.output.trim(), 'short');
});

test('[R1][E1] a failing command that prints nothing has an empty output', () => {
  const bad = run(['exit 4']);
  assert.equal(bad.exit, 4);
  assert.equal(bad.output, '');
});

test('[R3][E2] no setup file means no commands and no result', () => {
  assert.equal(runSetup({ ok: true, commands: [] }, { cwd: tmpdir(), env: { PATH: process.env.PATH } }), null);
});

test('[R3][E3] a command that exits zero yields no result, however much it prints', () => {
  assert.equal(run(['echo noisy; echo loud >&2']), null);
});

test('[R3][E4] an unusable setup file is reported as before, with no command output', () => {
  const detail = `${SETUP_PATH} is not usable: must be a JSON array of strings`;
  const bad = runSetup({ ok: false, detail }, { cwd: tmpdir(), env: {} });
  assert.deepEqual(bad, { reason: 'setup-failed', detail });
  assert.equal(bad.output, undefined);
});

test('[R4] a setup failure at run start ends the run with the output in its reason', (t) => {
  // The printed text is computed by the shell, so it appears only in the output, never in the command text.
  const failing = 'test -e $TMPDIR/allow || { echo "composer-missing-$((40 + 2))"; exit 5; }';
  const L = loopRepo([attempt()], {
    started: false,
    runRepoOpts: { files: { 'frozen/check.js': CHECK_JS, [SETUP_PATH]: JSON.stringify([failing]) }, specOpts: { checks: ['node frozen/check.js'] } },
  });
  t.after(L.cleanup);
  writeFileSync(join(L.tmp, 'allow'), '');
  assert.equal(L.approve().status, 0);
  const s = L.start();
  assert.equal(s.status, 0, `${s.stdout}${s.stderr}`);
  L.runId = s.json.runId;
  rmSync(join(L.tmp, 'allow'), { force: true });
  const out = L.loop();
  assert.equal(out.status, 1, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.result, 'setup-failed');
  assert.ok(out.json.reason.includes(failing), out.json.reason);
  assert.ok(out.json.reason.includes('composer-missing-42'), out.json.reason);
  assert.deepEqual(types(L), ['approved', 'run-start', 'run-end']);
});
