// `rad`, the session's own commands (M4b R5, R6; PRD R12, R30): `rad meter` and `rad blocked <reason>`.
// They talk to the launcher through files in the run directory named by RAD_RUN_DIR.
// Exit codes: 0 done, 2 usage error, missing RAD_RUN_DIR or an unreadable file.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const METER_FILE = 'meter.json';
const BLOCKED_FILE = 'blocked.json';
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;

class UsageError extends Error {}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function runDirOf(env) {
  if (!env.RAD_RUN_DIR) throw new UsageError('RAD_RUN_DIR is not set; this command only works inside a run');
  return env.RAD_RUN_DIR;
}

function readMeter(dir) {
  let meter;
  try {
    meter = JSON.parse(readFileSync(join(dir, METER_FILE), 'utf8'));
  } catch (e) {
    throw new UsageError(`cannot read the meter in ${dir}: ${e.message}`);
  }
  const t = meter?.tokens;
  const ok = isNumber(meter?.startedAt) && isNumber(meter?.ceilingMs) && isNumber(meter?.turns)
    && t && ['input', 'output', 'cacheCreation', 'cacheRead'].every((k) => isNumber(t[k]));
  if (!ok) throw new UsageError(`the meter file in ${dir} is damaged`);
  return meter;
}

function clock(ms) {
  const seconds = Math.floor(Math.max(0, ms) / MS_PER_SECOND);
  const mm = Math.floor(seconds / SECONDS_PER_MINUTE);
  return `${mm}m${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}s`;
}

function meter(env, out) {
  const m = readMeter(runDirOf(env));
  const elapsed = Math.max(0, Date.now() - m.startedAt);
  out(`elapsed: ${clock(elapsed)}`);
  out(`remaining: ${clock(m.ceilingMs - elapsed)}`);
  out(`turns: ${m.turns}`);
  out(`tokens: input ${m.tokens.input}, output ${m.tokens.output}, cache-write ${m.tokens.cacheCreation}, cache-read ${m.tokens.cacheRead}`);
}

function blocked(args, env, out) {
  const dir = runDirOf(env);
  const reason = args.join(' ').trim();
  if (reason === '') throw new UsageError('give a reason: rad blocked "<reason>"');
  try {
    writeFileSync(join(dir, BLOCKED_FILE), JSON.stringify({ reason, at: new Date().toISOString() }), { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') return out('a blocked exit is already recorded; the run is ending');
    throw e;
  }
  out('recorded: the run ends now');
}

/**
 * @param {string[]} argv  arguments after the program name
 * @param {{ env?: object, out?: Function, err?: Function }} [io]
 * @returns {number} exit code
 */
export function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = io.err ?? ((s) => process.stderr.write(`${s}\n`));
  const [command, ...rest] = Array.isArray(argv) ? argv : [];
  try {
    if (command === 'meter') meter(env, out);
    else if (command === 'blocked') blocked(rest, env, out);
    else throw new UsageError('usage: rad meter | rad blocked "<reason>"');
    return 0;
  } catch (e) {
    err(`rad: ${e.message}`);
    return 2;
  }
}
