// Plumbing for the M3 tests: a repo holding a committed spec plus frozen checks, and the rad-run CLI runner.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makeRepo, makeTmp, lines } from './gitrepo.js';
import { specText } from './spec.js';

export const RUN_BIN = fileURLToPath(new URL('../../bin/rad-run', import.meta.url));
export const SPEC = 'spec.md';
export const RED_CHECK = 'node frozen/red.js';
export const GREEN_CHECK = 'node frozen/ok.js';

const CLEAN_GIT = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

/** Parent env minus RAD_RUN_DIR; tests that want it pass it via the env option. */
function inheritedEnv() {
  const { RAD_RUN_DIR: _drop, ...rest } = process.env;
  return rest;
}

/** Run `v3/bin/rad-run` in `cwd`. TMPDIR is a private dir so tests can see leftovers. */
export function runCli(cwd, args, { env = {}, tmp } = {}) {
  const r = spawnSync(process.execPath, [RUN_BIN, ...args], {
    cwd, encoding: 'utf8', env: { ...inheritedEnv(), ...CLEAN_GIT, ...(tmp ? { TMPDIR: tmp } : {}), ...env },
  });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { json = null; }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

/**
 * A repo whose HEAD commits SPEC (lint-clean, one check that is red pre-change) and the frozen files.
 * @param {object} [o]
 * @param {object} [o.specOpts]  passed to specText; checks default to one red check
 * @param {string} [o.text]      full spec text, replacing specText
 * @param {Record<string,string>} [o.files]  extra files committed with the spec
 */
export function runRepo({ specOpts = {}, text, files = {} } = {}) {
  const repo = makeRepo();
  const tmp = makeTmp('rad-m3-tmp-');
  repo.write('src/app.js', lines(3));
  repo.write('frozen/red.js', 'process.exit(1);\n');
  repo.write('frozen/ok.js', 'process.exit(0);\n');
  for (const [path, content] of Object.entries(files)) repo.write(path, content);
  repo.write(SPEC, text ?? specText({ checks: [RED_CHECK], ...specOpts }));
  repo.commit('spec');
  const run = (args, opts = {}) => runCli(repo.dir, args, { tmp, ...opts });
  const approve = (extra = []) => run(['approve', '--spec', SPEC, ...extra]);
  const start = (extra = []) => run(['start', '--spec', SPEC, ...extra]);
  const cleanup = () => {
    repo.cleanup();
    rmSync(tmp, { recursive: true, force: true });
  };
  return { repo, tmp, run, approve, start, cleanup };
}
