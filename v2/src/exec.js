// Scrubbed environment for running repository code (R14).
//
// LIMIT: this only controls what the child process inherits through its environment
// and HOME. It does NOT stop reads by absolute path (e.g. /Users/<me>/.ssh) or
// outbound network access; that residual risk is PRD Q4 and needs an OS sandbox.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Variables allowed through unchanged. HOME is never copied; it is always the throwaway dir. */
export const ENV_ALLOW_LIST = Object.freeze(['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'TERM', 'USER']);

const HOME_PREFIX = 'rad-home-';

/**
 * Build a fresh env containing only allow-listed keys from `source`, plus HOME=`home`.
 * Pure: `source` is never mutated. Throws when `home` is not a non-empty string.
 * @param {{ source?: Record<string, string|undefined>, home: string }} opts
 * @returns {Record<string, string>}
 */
export function scrubbedEnv({ source = process.env, home } = {}) {
  if (typeof home !== 'string' || home === '') {
    throw new TypeError('scrubbedEnv: `home` (a throwaway directory) is required');
  }
  if (source === null || typeof source !== 'object') {
    throw new TypeError('scrubbedEnv: `source` must be an object');
  }
  const env = {};
  for (const key of ENV_ALLOW_LIST) {
    if (Object.hasOwn(source, key) && typeof source[key] === 'string') env[key] = source[key];
  }
  env.HOME = home;
  return env;
}

/**
 * Create an empty throwaway HOME directory.
 * @returns {{ dir: string, cleanup: () => void }}
 */
export function makeThrowawayHome() {
  const dir = mkdtempSync(join(tmpdir(), HOME_PREFIX));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// Unmeasured default (plan Risks: check timeout); matches the plan's CHECK_TIMEOUT_MS.
export const CHECK_TIMEOUT_MS = 120_000;
const NAME_PATTERN_FLAG = '--test-name-pattern';

/** Default runner: the check command through `sh -c` with the given cwd, env and timeout. */
function defaultRun(command, { cwd, env, timeoutMs }) {
  return spawnSync('sh', ['-c', command], { cwd, env, timeout: timeoutMs, encoding: 'utf8' });
}

const fail = (line, message) => ({ line, rule: 'R6', message });

/** A crash, spawn error or timeout yields a null/undefined status; all of those count as red. */
const isRed = (result) => !result || typeof result.status !== 'number' || result.status !== 0;

function judgeCheck(check, result) {
  if (isRed(result)) return null;
  const hint = check.command.includes(NAME_PATTERN_FLAG)
    ? ` (${NAME_PATTERN_FLAG} may match no tests, which exits zero)` : '';
  return fail(check.line, `check ${check.id} passes pre-change; a check must fail before the change${hint}`);
}

function baselineFailure(check) {
  const reason = typeof check.baseline.reason === 'string' ? check.baseline.reason.trim() : '';
  return reason === '' ? fail(check.line, `check ${check.id} is marked Baseline: green without a reason`) : null;
}

/**
 * Executing lint stage (R6): every check must be red against the pre-change tree.
 * Returns structured failures; never throws on bad spec input. Pass `env` to reuse an
 * environment, otherwise a scrubbed env with a throwaway HOME is built and cleaned up.
 * @param {{ ok?: boolean, checks?: Array }} spec  a parseSpec result
 * @param {{ cwd: string, env?: object, run?: Function, timeoutMs?: number }} opts
 * @returns {Array<{line:number, rule:string, message:string}>}
 */
export function runChecks(spec, { cwd, env, run = defaultRun, timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  if (!spec || spec.ok === false || !Array.isArray(spec.checks)) {
    return [fail(0, 'cannot execute checks: spec did not parse')];
  }
  if (typeof cwd !== 'string' || cwd === '') return [fail(0, 'runChecks requires a cwd')];
  const home = env ? null : makeThrowawayHome();
  try {
    const childEnv = env ?? scrubbedEnv({ home: home.dir });
    return spec.checks.flatMap((check) => {
      if (check.baseline) return [baselineFailure(check)].filter(Boolean);
      return [judgeCheck(check, run(check.command, { cwd, env: childEnv, timeoutMs }))].filter(Boolean);
    });
  } finally {
    home?.cleanup();
  }
}
