// Run the spec's checks once each, in the scrubbed environment (M2 R10; PRD R14, R16).

import { spawnSync } from 'node:child_process';
import { scrubbedEnv, makeThrowawayHome, CHECK_TIMEOUT_MS } from './exec.js';
import { runSetup } from './setup.js';

const TAIL_CHARS = 600;
const NO_EXIT = -1; // killed by timeout or failed to spawn

const tail = (text) => (typeof text === 'string' ? text.slice(-TAIL_CHARS) : '');

/**
 * @param {{checks: Array<{id: string, command: string}>}} parse  a parseSpec() result
 * @param {string} cwd  the temporary checkout
 * @returns {{ checks: Array<{id: string, exit: number}>, failures: Array<{reason: string, id: string, exit: number, detail: string}> }}
 */
export function runSpecChecks(parse, cwd, setup) {
  const home = makeThrowawayHome();
  try {
    const env = scrubbedEnv({ home: home.dir });
    const checks = [];
    const failures = [];
    const bad = setup ? runSetup(setup, { cwd, env }) : null;
    if (bad) return { checks, failures: [bad] };
    for (const check of parse.checks) {
      const r = spawnSync('sh', ['-c', check.command], {
        cwd, env, timeout: CHECK_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      });
      const exit = typeof r.status === 'number' ? r.status : NO_EXIT;
      checks.push({ id: check.id, exit });
      if (exit !== 0) {
        failures.push({ reason: 'check-failed', id: check.id, exit, detail: tail(r.stderr) || tail(r.stdout) });
      }
    }
    return { checks, failures };
  } finally {
    home.cleanup();
  }
}
