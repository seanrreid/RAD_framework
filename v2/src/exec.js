// Scrubbed environment for running repository code (R14).
//
// LIMIT: this only controls what the child process inherits through its environment
// and HOME. It does NOT stop reads by absolute path (e.g. /Users/<me>/.ssh) or
// outbound network access; that residual risk is PRD Q4 and needs an OS sandbox.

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
