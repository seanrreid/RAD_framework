// Gate configuration (M2 R5). Fail closed: any problem is an Error, never a silent default.
// Lives in v3/ until the switchover moves it into protected config (PRD R33).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('../gate.config.json', import.meta.url));

const BUDGET_KEYS = ['small', 'normal', 'hardCap'];
const GLOB_KEYS = ['generatedPaths', 'testPaths'];

function configError(message) {
  throw new Error(`gate config: ${message}`);
}

const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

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

function checkBudget(budget) {
  if (budget === null || typeof budget !== 'object' || Array.isArray(budget)) {
    configError('reviewBudget must be an object');
  }
  for (const key of BUDGET_KEYS) {
    if (!isPositiveInt(budget[key])) configError(`reviewBudget.${key} must be a positive integer`);
  }
}

function checkGlobs(config, key) {
  const value = config[key];
  if (!Array.isArray(value) || !value.every((g) => typeof g === 'string' && g.trim() !== '')) {
    configError(`${key} must be an array of non-empty glob strings`);
  }
}

/**
 * Load and validate the gate config. Throws an Error naming the problem.
 * @param {string} [path]
 * @returns {{reviewBudget:{small:number,normal:number,hardCap:number}, generatedPaths:string[], testPaths:string[]}}
 */
export function loadGateConfig(path = DEFAULT_CONFIG_PATH) {
  const config = readJson(path);
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    configError('top level must be an object');
  }
  checkBudget(config.reviewBudget);
  for (const key of GLOB_KEYS) checkGlobs(config, key);
  return config;
}
