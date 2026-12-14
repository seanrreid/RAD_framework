// Call the session-side `rad` binary (meter, blocked) as a child process, with an explicit environment.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAD_BIN } from './launchrepo.js';
import { makeTmp } from './gitrepo.js';

/** Run `rad <args>` with exactly `env` (no inheritance), returning status and output. */
export function runRad(args, env = {}) {
  const r = spawnSync(process.execPath, [RAD_BIN, ...args], { encoding: 'utf8', env });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

export const ZERO_TOKENS = Object.freeze({ input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });

/** A run directory holding a meter file, for calling `rad meter` without a launcher. */
export function meterDir({ startedAt = Date.now(), ceilingMs = 90 * 60_000, turns = 0, tokens = ZERO_TOKENS } = {}) {
  const dir = makeTmp('rad-m4b-run-');
  writeFileSync(join(dir, 'meter.json'), JSON.stringify({ startedAt, ceilingMs, turns, tokens }));
  return dir;
}
