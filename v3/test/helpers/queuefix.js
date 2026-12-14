// Fixtures for the M4c-2 queue tests: runs created by appending events, and runner configs with a given cap.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendEvent } from '../../src/events.js';
import { writeRunConfig } from './launchrepo.js';
import { makeTmp } from './gitrepo.js';

const tick = () => { const end = Date.now() + 3; while (Date.now() < end); }; // distinct timestamps

/** Append the events of a run that ended with `result` (no `run-end` when result is null: still in progress). */
export function addRun(repo, spec, runId, result, { head = `head-${runId}`, landed = false, discarded = false } = {}) {
  appendEvent(repo, spec, { type: 'session-start', runId });
  if (result !== null) {
    tick();
    appendEvent(repo, spec, { type: 'run-end', runId, result, reason: null, attempts: 1, head });
  }
  if (landed) appendEvent(repo, spec, { type: 'landed', runId });
  if (discarded) appendEvent(repo, spec, { type: 'discarded', runId });
  tick();
}

/** A runner config file whose queueCap is `cap`, pointing at a real executable so the full loader accepts it. */
export const capConfig = (cap) => writeRunConfig(process.execPath, { queueCap: cap });

/** A runner config file with arbitrary content, for the cap loader. */
export function rawConfig(content) {
  const path = join(makeTmp('rad-m4c2-cfg-'), 'run.config.json');
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  return path;
}
