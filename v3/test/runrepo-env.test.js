// The rad-run test runner must not leak an inherited RAD_RUN_DIR into the child; an explicit one still passes through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { landRepo } from './helpers/landfix.js';
import { makeTmp } from './helpers/gitrepo.js';

/** Run fn with RAD_RUN_DIR in this process set to `value` (undefined = deleted), then restore it. */
function withInherited(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, 'RAD_RUN_DIR');
  const old = process.env.RAD_RUN_DIR;
  if (value === undefined) delete process.env.RAD_RUN_DIR; else process.env.RAD_RUN_DIR = value;
  try { return fn(); } finally {
    if (had) process.env.RAD_RUN_DIR = old; else delete process.env.RAD_RUN_DIR;
  }
}

test('[R1][E1] an inherited RAD_RUN_DIR does not stop land in the test runner', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const out = withInherited('/inherited/run', () => F.land(run));
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
});

test('[R1][E2] an inherited RAD_RUN_DIR does not stop clean in the test runner', (t) => {
  const F = landRepo();
  const home = makeTmp('rad-env-home-');
  t.after(() => { F.cleanup(); rmSync(home, { recursive: true, force: true }); });
  const out = withInherited('/inherited/run', () => F.run(['clean', '--config', F.configPath], { env: { HOME: home } }));
  assert.notEqual(out.json?.reason, 'inside-session', `${out.stdout}${out.stderr}`);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
});

test('[R2][E3] an explicit RAD_RUN_DIR in env reaches the child (land refused inside-session) while an inherited one is dropped', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const refused = withInherited('/inherited/run', () => F.land(run, { env: { RAD_RUN_DIR: '/explicit' } }));
  assert.equal(refused.json?.reason, 'inside-session', `${refused.stdout}${refused.stderr}`);
  const ok = withInherited('/inherited/run', () => F.land(run));
  assert.equal(ok.status, 0, `${ok.stdout}${ok.stderr}`);
});

test('[R1][E4] an empty inherited RAD_RUN_DIR and an unset one both leave land working', (t) => {
  // One fixture per case: a second run from the same snapshot would be refused as main-moved after the first lands.
  for (const inherited of ['', undefined]) {
    const F = landRepo();
    t.after(F.cleanup);
    const run = F.deliver();
    const out = withInherited(inherited, () => F.land(run));
    assert.equal(out.status, 0, `inherited=${JSON.stringify(inherited)}: ${out.stdout}${out.stderr}`);
  }
});

test('[R3][E5] the rest of the inherited environment still reaches the child', (t) => {
  const F = landRepo();
  t.after(F.cleanup);
  const run = F.deliver();
  const out = withInherited('/inherited/run', () => F.land(run, { env: { RAD_RUN_DIR: '' } }));
  // PATH must survive the filtering or git inside land could not run; an empty explicit value is passed through unchanged.
  assert.notEqual(out.status, null, `${out.stdout}${out.stderr}`);
  assert.equal(out.json?.reason, undefined, `${out.stdout}${out.stderr}`);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
});
