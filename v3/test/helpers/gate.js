// Shared plumbing for the M2 tests: the CLI runner, a known-good config, and path constants.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTmp } from './gitrepo.js';

export const GATE_BIN = fileURLToPath(new URL('../../bin/rad-gate', import.meta.url));
export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../../gate.config.json', import.meta.url));

/** The shape gate.config.json must have. Numbers here match the provisional PRD Q12 defaults. */
export const TEST_CONFIG = Object.freeze({
  reviewBudget: Object.freeze({ small: 100, normal: 400, hardCap: 1000 }),
  generatedPaths: Object.freeze(['**/package-lock.json', 'package-lock.json', 'dist/**', '**/generated/**']),
  testPaths: Object.freeze(['**/*.test.js', 'test/**', 'tests/**', '**/__tests__/**']),
});

/** Write a config file (outside any repo under test) and return its path. */
export function writeConfig(overrides = {}) {
  const path = join(makeTmp('rad-m2-config-'), 'gate.config.json');
  writeFileSync(path, JSON.stringify({ ...TEST_CONFIG, ...overrides }, null, 2));
  return path;
}

/**
 * Run `v3/bin/rad-gate` as a child process.
 * @returns {{status:number|null, stdout:string, stderr:string, json:object|null}}
 */
export function runGateCli(args, { env = {}, base = process.env } = {}) {
  const r = spawnSync(process.execPath, [GATE_BIN, ...args], { encoding: 'utf8', env: { ...base, ...env } });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { json = null; }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

export const reasons = (json) => (json?.failures ?? []).map((f) => f.reason);
