// Fixtures for the M4c-1 loop tests: a spec whose one check wants src/app.js to be exactly "hi\n", and
// scripted fake sessions that write (or fail to write) it.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launchRepo, init, assistant, result, MODEL, SESSION_ID, SPEC } from './launchrepo.js';
import { readEvents } from '../../src/events.js';

export const CHECK_JS = "const fs = require('fs');\nprocess.exit(fs.readFileSync('src/app.js', 'utf8') === 'hi\\n' ? 0 : 1);\n";
export const GOOD = { 'src/app.js': 'hi\n' };
export const WRONG = (n = 1) => ({ 'src/app.js': `wrong ${n}\n` });

/** One fake session: init, file writes, a decision log, then a result. `log: null` writes no log. */
export function attempt({ write = GOOD, log = 'chose the obvious edit', sid = SESSION_ID, res = result(), exit = 0, extra = [], tokens = {} } = {}) {
  return {
    steps: [
      { print: [init(MODEL, sid)] },
      { write },
      ...(log === null ? [] : [{ log }]),
      ...extra,
      { print: [assistant({ input_tokens: 2, output_tokens: 5, ...tokens }), res] },
      { exit },
    ],
  };
}

/** A repo set up for the loop: the check fixture, a started run, and the given per-invocation sessions. */
export function loopRepo(invocations, { config = {}, runRepoOpts = {}, started = true } = {}) {
  return launchRepo({
    scenario: { invocations },
    config,
    started,
    runRepoOpts: { files: { 'frozen/check.js': CHECK_JS }, specOpts: { checks: ['node frozen/check.js'] }, ...runRepoOpts },
  });
}

export const events = (L) => readEvents(L.repo.dir, SPEC);
export const types = (L) => events(L).map((e) => e.type);
export const ofType = (L, type) => events(L).filter((e) => e.type === type);
export const wsGit = (L, ...args) => execFileSync('git', args, { cwd: join(L.dir(), 'work'), encoding: 'utf8' }).trim();
export const readReport = (L) => JSON.parse(execFileSync('cat', [join(L.dir(), 'report.json')], { encoding: 'utf8' }));
export { SPEC };
