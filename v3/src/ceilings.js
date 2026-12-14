// A run's ceilings (M4a R3): the size default, overridden by whatever the spec's `Budget:` names.

import { computeSize } from './lint-static.js';
import { parseBudget } from './budget-field.js';

/**
 * @param {object} parse  a parseSpec result
 * @param {{ceilings: object}} runConfig
 * @returns {{usd: number, minutes: number}}
 * @throws when the spec's Budget does not parse (lint rejects such specs first)
 */
export function resolveCeilings(parse, runConfig) {
  const defaults = runConfig.ceilings[computeSize(parse).size];
  const field = parse.fields.Budget;
  if (!field) return { usd: defaults.usd, minutes: defaults.minutes };
  const budget = parseBudget(field.value);
  if (!budget.ok) throw new Error(budget.error);
  return { usd: budget.usd ?? defaults.usd, minutes: budget.minutes ?? defaults.minutes };
}
