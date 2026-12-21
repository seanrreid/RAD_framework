// Runner configuration (M4a R1). Fail closed: any problem is an Error naming the key, never a default.
// Lives in v3/ until the switchover moves it into protected config.

import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_RUN_CONFIG_PATH = fileURLToPath(new URL('../run.config.json', import.meta.url));

const CEILING_KEYS = ['small', 'normal', 'hardCap'];

function configError(message) {
  throw new Error(`run config: ${message}`);
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function readJson(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    return configError(`cannot read ${path}: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return configError(`${path} is not valid JSON: ${e.message}`);
  }
}

/** The review-queue cap (PRD R37): a positive integer. */
function checkQueueCap(value) {
  if (!Number.isInteger(value) || value <= 0) configError('queueCap must be a positive integer');
  return value;
}

/** Expand a leading `~/`, require an executable regular file; returns the absolute path. */
function resolveClaudePath(value) {
  if (typeof value !== 'string' || value === '') return configError('claudePath must be a non-empty path string');
  const path = value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
  if (!isAbsolute(path)) return configError('claudePath must be an absolute path (or start with ~/)');
  try {
    accessSync(path, constants.X_OK);
    if (!statSync(path).isFile()) throw new Error('not a file');
  } catch {
    configError(`claudePath ${path} is not an executable file`);
  }
  return path;
}

const GIT_DIR = '.git';

/** Expand a leading `~/`, require an absolute path, and refuse any `.git` segment (the session cannot edit there). */
function resolveRunsRoot(value) {
  if (typeof value !== 'string' || value === '') return configError('runsRoot must be a non-empty path');
  const path = value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
  if (!isAbsolute(path)) return configError('runsRoot must be an absolute path (or start with ~/)');
  if (path.split(sep).includes(GIT_DIR)) return configError('runsRoot must not be inside a .git directory: the session cannot edit files there');
  return path;
}

function checkCeilings(ceilings) {
  if (!isObject(ceilings)) configError('ceilings must be an object');
  for (const size of CEILING_KEYS) {
    const c = ceilings[size];
    if (!isObject(c)) configError(`ceilings.${size} must be an object with usd and minutes`);
    if (typeof c.usd !== 'number' || !Number.isFinite(c.usd) || c.usd <= 0) configError(`ceilings.${size}.usd must be a positive number`);
    if (!Number.isInteger(c.minutes) || c.minutes <= 0) configError(`ceilings.${size}.minutes must be a positive integer`);
  }
}

/**
 * Load and validate the runner config. Throws an Error naming the problem.
 * @param {string} [path]
 * @returns {{claudePath:string, model:string, ceilings:object, timeOnly:boolean, runsRoot:string, retries:number, queueCap:number}}
 */
export function loadRunConfig(path = DEFAULT_RUN_CONFIG_PATH) {
  const config = readJson(path);
  if (!isObject(config)) configError('top level must be an object');
  const claudePath = resolveClaudePath(config.claudePath);
  if (typeof config.model !== 'string' || config.model.trim() === '') configError('model must be a non-empty string');
  checkCeilings(config.ceilings);
  if (typeof config.timeOnly !== 'boolean') configError('timeOnly must be true or false');
  if (!Number.isInteger(config.retries) || config.retries < 0) configError('retries must be a non-negative integer');
  checkQueueCap(config.queueCap);
  return { ...config, claudePath, runsRoot: resolveRunsRoot(config.runsRoot) };
}

/** Only the review-queue cap, so `start` and `queue` do not need Claude installed. */
export function loadQueueCap(path = DEFAULT_RUN_CONFIG_PATH) {
  const config = readJson(path);
  if (!isObject(config)) configError('top level must be an object');
  return checkQueueCap(config.queueCap);
}

/** Only the runs root, so `land` does not need Claude installed. */
export function loadRunsRoot(path = DEFAULT_RUN_CONFIG_PATH) {
  const config = readJson(path);
  if (!isObject(config)) configError('top level must be an object');
  return resolveRunsRoot(config.runsRoot);
}

/** What drafting needs (M5c R10): the session settings and the draft ceiling, nothing about runs. */
export function loadDraftConfig(path = DEFAULT_RUN_CONFIG_PATH) {
  const config = readJson(path);
  if (!isObject(config)) configError('top level must be an object');
  const claudePath = resolveClaudePath(config.claudePath);
  if (typeof config.model !== 'string' || config.model.trim() === '') configError('model must be a non-empty string');
  if (typeof config.timeOnly !== 'boolean') configError('timeOnly must be true or false');
  const { draft } = config;
  if (!isObject(draft)) configError('draft must be an object with usd and minutes');
  for (const key of ['usd', 'minutes']) {
    if (typeof draft[key] !== 'number' || !Number.isFinite(draft[key]) || draft[key] <= 0) configError(`draft.${key} must be a positive number`);
  }
  return { claudePath, model: config.model, timeOnly: config.timeOnly, runsRoot: resolveRunsRoot(config.runsRoot), draft: { usd: draft.usd, minutes: draft.minutes } };
}
