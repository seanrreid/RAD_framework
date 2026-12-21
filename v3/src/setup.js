// Repository check setup: commands from .rad/check-setup.json at the approved snapshot commit, run before checks.
// Same scrubbed env, throwaway HOME, shell and timeout as a check. Same residual risks (see exec.js).

import { spawnSync } from 'node:child_process';
import { git } from './git.js';
import { CHECK_TIMEOUT_MS } from './exec.js';

export const SETUP_PATH = '.rad/check-setup.json';
const OUTPUT_TAIL_CHARS = 600;
const NO_EXIT = -1; // killed by timeout or failed to spawn

const invalid = (why) => ({ ok: false, detail: `${SETUP_PATH} is not usable: ${why}` });

/**
 * Read the setup commands from `commit` (never from a working tree).
 * @returns {{ ok: true, commands: string[] } | { ok: false, detail: string }}
 */
export function readSetup(repo, commit) {
  let listed;
  try {
    listed = git(repo, ['ls-tree', '--name-only', commit, '--', SETUP_PATH]).trim();
  } catch {
    return invalid('cannot be listed at the snapshot');
  }
  if (listed === '') return { ok: true, commands: [] };
  let text;
  try {
    text = git(repo, ['show', `${commit}:${SETUP_PATH}`]);
  } catch {
    return invalid('cannot be read at the snapshot');
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return invalid('not valid JSON');
  }
  if (!Array.isArray(value) || value.some((c) => typeof c !== 'string')) return invalid('must be a JSON array of strings');
  return { ok: true, commands: value };
}

/**
 * Run the setup in order in `cwd`; stop at the first failure.
 * @returns {null | { reason: 'setup-failed', command?: string, exit?: number, detail: string }}
 */
export function runSetup(setup, { cwd, env, timeoutMs = CHECK_TIMEOUT_MS }) {
  if (!setup.ok) return { reason: 'setup-failed', detail: setup.detail };
  for (const command of setup.commands) {
    const r = spawnSync('sh', ['-c', command], { cwd, env, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const exit = typeof r.status === 'number' ? r.status : NO_EXIT;
    if (exit !== 0) {
      const output = `${r.stdout || ''}${r.stderr || ''}`.slice(-OUTPUT_TAIL_CHARS);
      const base = `setup command "${command}" failed with exit ${exit} (${SETUP_PATH})`;
      return { reason: 'setup-failed', command, exit, output, detail: output ? `${base}\n${output}` : base };
    }
  }
  return null;
}
