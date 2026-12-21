// Static spec lint (PRD R3, R4, R5, R29). Pure: takes a parseSpec() result, executes nothing.
// Every lint returns an array of failures {line, rule, message}; an empty array means clean.

import {
  isProtected, isManifest, isCiFile, isConfigFile, hasWildcard, coveredBy, normalisePath,
} from './paths.js';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { loadGateConfig } from './config.js';
import { loadRunConfig } from './run-config.js';
import { parseBudget } from './budget-field.js';

const REQUIRED_SECTIONS = ['Intent', 'Non-goals', 'Scope', 'Rules', 'Edge cases', 'Checks', 'Done', 'Assumptions'];
const EDGE_CATEGORIES = ['empty', 'missing', 'zero', 'non-array'];
const FIRST_LINE = 1;
const SMALL_MAX_FILES = 5;
const SIZES = ['small', 'normal'];

/**
 * JS copy of RAD_HIGH_RISK_DEFAULT_PATTERN from scripts/lib/plan-paths.sh (v1's high-risk path
 * safety net), the fifth force-normal class for R5. static.test.js drift-tests it; edit both together.
 */
export const HIGH_RISK_PATTERN =
  String.raw`(^|[/_.-])(o?auth(n|z|entication|enticate|orization|orize)?|payments?|billing|migrations?|secrets?|credentials?|tokens?)([/_.-]|[A-Z0-9]|$)`;
const HIGH_RISK_RE = new RegExp(HIGH_RISK_PATTERN);

const NONE_RE = /^(none|n\/a|-)?\.?$/i;
const LIST_SPLIT_RE = /[,\n]/;
const ENV_ASSIGN_RE = /^[A-Za-z_]\w*=/;
const EXTENSION_RE = /\.[A-Za-z]\w*$/;
const TRAILING_OPERATOR_RE = /[;|&]+$/;

const RULE_ID_RE = /^R\d+$/;
const EDGE_ID_RE = /^E\d+$/;
const ALL_CITATION = 'all';

function fail(line, rule, message) {
  return { line: line > 0 ? line : FIRST_LINE, rule, message };
}

function sectionLine(parse, name) {
  const wanted = name.toLowerCase();
  const section = parse.sections.find((s) => s.name.toLowerCase() === wanted);
  return section ? section.line : FIRST_LINE;
}

function hasSection(parse, name) {
  const wanted = name.toLowerCase();
  return parse.sections.some((s) => s.name.toLowerCase() === wanted) || Boolean(parse.fields[name]);
}

function lintRequiredSections(parse) {
  return REQUIRED_SECTIONS.filter((name) => !hasSection(parse, name))
    .map((name) => fail(FIRST_LINE, 'R3', `missing required section: ${name}`));
}

function lintRuleIds(parse) {
  const failures = [];
  if (parse.rules.length === 0) failures.push(fail(sectionLine(parse, 'Rules'), 'R3', 'spec has zero rules'));
  const firstSeen = new Map();
  for (const rule of parse.rules) {
    if (firstSeen.has(rule.id)) {
      failures.push(fail(rule.line, 'R3', `duplicate rule ID ${rule.id} (first defined at line ${firstSeen.get(rule.id)})`));
    } else {
      firstSeen.set(rule.id, rule.line);
    }
  }
  return failures;
}

function lintRulesHaveChecks(parse) {
  const cited = new Set(parse.checks.flatMap((c) => c.cites));
  const seen = new Set();
  const failures = [];
  for (const rule of parse.rules) {
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    if (!cited.has(rule.id)) failures.push(fail(rule.line, 'R3', `rule ${rule.id} has no check`));
  }
  return failures;
}

function citationProblem(cite, ruleIds, edgeIds) {
  if (cite === ALL_CITATION) return `cites [all], which is not accepted; cite rule IDs explicitly`;
  if (RULE_ID_RE.test(cite) && !ruleIds.has(cite)) return `cites unknown rule ${cite}`;
  if (EDGE_ID_RE.test(cite) && !edgeIds.has(cite)) return `cites unknown edge case ${cite}`;
  if (!RULE_ID_RE.test(cite) && !EDGE_ID_RE.test(cite)) return `cites unknown ID "${cite}"`;
  return null;
}

function lintCheckCitations(parse) {
  const ruleIds = new Set(parse.rules.map((r) => r.id));
  const edgeIds = new Set(parse.edgeCases.map((e) => e.id));
  const failures = [];
  for (const check of parse.checks) {
    for (const cite of check.cites) {
      const problem = citationProblem(cite, ruleIds, edgeIds);
      if (problem) failures.push(fail(check.line, 'R3', `check ${check.id} ${problem}`));
    }
    if (!check.cites.some((c) => ruleIds.has(c))) {
      failures.push(fail(check.line, 'R3', `check ${check.id} cites no existing rule`));
    }
  }
  return failures;
}

/** R3: required sections, unique rule IDs, at least one rule, every rule checked, every check cites a rule. */
export function lintStructure(parse) {
  if (!parse || parse.ok === false) return parse && parse.failures ? [...parse.failures] : [fail(FIRST_LINE, 'parse', 'no parse result')];
  return [
    ...lintRequiredSections(parse),
    ...lintRuleIds(parse),
    ...lintRulesHaveChecks(parse),
    ...lintCheckCitations(parse),
  ];
}

/** R4: every edge-case category is tagged on an edge case or explicitly N/A'd with a reason. */
export function lintCategories(parse) {
  if (!parse || parse.ok === false) return [];
  const line = sectionLine(parse, 'Edge cases');
  const failures = [];
  for (const category of EDGE_CATEGORIES) {
    if (parse.edgeCases.some((e) => (e.categories || [e.category]).includes(category))) continue;
    const na = parse.naLines.find((n) => n.category === category);
    if (na && na.reason !== '') continue;
    const detail = na ? `its N/A {${category}} line has no reason` : `no tagged edge case and no "N/A {${category}}: <reason>" line`;
    failures.push(fail(na ? na.line : line, 'R4', `category {${category}}: ${detail}`));
  }
  return failures;
}

// ---- Size and Frozen lint (Task 2.2) ----

function fieldValue(parse, name) {
  return parse.fields[name] ? parse.fields[name].value : '';
}

function fieldLine(parse, name) {
  return parse.fields[name] ? parse.fields[name].line : FIRST_LINE;
}

function splitList(value) {
  return value.split(LIST_SPLIT_RE).map((e) => e.trim().replace(/^`+|`+$/g, '').trim()).filter(Boolean);
}

const isNone = (value) => NONE_RE.test(value.trim());

export function listField(parse, name) {
  const value = fieldValue(parse, name);
  return isNone(value) ? [] : splitList(value);
}

/** Why a single Scope entry forces `normal`; an empty array means it is an ordinary file. */
function entryReasons(entry) {
  const reasons = [];
  if (hasWildcard(entry)) reasons.push(`${entry} is a wildcard, not an explicit file`);
  else if (entry.endsWith('/')) reasons.push(`${entry} is a directory, not an explicit file`);
  if (isProtected(entry)) reasons.push(`${entry} is a protected path`);
  if (isManifest(entry)) reasons.push(`${entry} is a package manifest or lockfile`);
  if (isCiFile(entry)) reasons.push(`${entry} is a CI workflow`);
  if (isConfigFile(entry)) reasons.push(`${entry} is a schema or config file`);
  if (HIGH_RISK_RE.test(entry)) reasons.push(`${entry} matches the high-risk path pattern`);
  return reasons;
}

/**
 * R5: compute size from Scope. `small` only when every rule holds; otherwise `normal`.
 * An empty or missing Scope yields `normal` with a reason (lintSize reports it as a failure).
 * @returns {{size: 'small'|'normal', reasons: string[]}}
 */
export function computeSize(parse) {
  if (!parse || parse.ok === false) return { size: 'normal', reasons: ['spec did not parse'] };
  const scope = listField(parse, 'Scope');
  if (scope.length === 0) return { size: 'normal', reasons: ['Scope is empty'] };
  const frozen = listField(parse, 'Frozen');
  const counted = scope.filter((entry) => !coveredBy(entry, frozen));
  const reasons = scope.flatMap(entryReasons);
  if (counted.length > SMALL_MAX_FILES) reasons.push(`Scope lists ${counted.length} files (max ${SMALL_MAX_FILES}, Frozen files not counted)`);
  if (listField(parse, 'Deletes').length > 0) reasons.push('spec declares deletions');
  if (listField(parse, 'Credentials').length > 0) reasons.push('spec declares a credential exception');
  if (listField(parse, 'Edits-tests').length > 0) reasons.push('spec declares Edits-tests entries (R35)');
  return { size: reasons.length === 0 ? 'small' : 'normal', reasons };
}

function declaredSizeProblem(parse, computed) {
  const raw = fieldValue(parse, 'Size').trim().split(/\s+/)[0].toLowerCase();
  if (!SIZES.includes(raw)) return `declared Size "${raw}" must be one of ${SIZES.join(', ')}`;
  if (raw === computed.size) return null;
  const why = computed.reasons.length > 0 ? `: ${computed.reasons.join('; ')}` : '';
  return `declared Size "${raw}" disagrees with computed Size "${computed.size}"${why}`;
}

/** R5: empty Scope fails; a declared Size that disagrees with the computed one fails. */
export function lintSize(parse) {
  if (!parse || parse.ok === false) return [];
  if (listField(parse, 'Scope').length === 0) return [fail(fieldLine(parse, 'Scope'), 'R5', 'Scope is empty')];
  if (!parse.fields.Size) return [];
  const problem = declaredSizeProblem(parse, computeSize(parse));
  return problem ? [fail(fieldLine(parse, 'Size'), 'R5', problem)] : [];
}

/** Quote-aware split of a check command into words (no expansion, no execution). */
function shellWords(command) {
  const words = [];
  let word = '';
  let quote = null;
  let started = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += ch;
    } else if (ch === "'" || ch === '"') { quote = ch; started = true; }
    else if (ch === '\\' && i + 1 < command.length) { word += command[++i]; started = true; }
    else if (/\s/.test(ch)) {
      if (started || word) words.push(word);
      word = ''; started = false;
    } else { word += ch; started = true; }
  }
  if (started || word) words.push(word);
  return words;
}

function looksLikePath(word) {
  return word !== '' && !word.includes('://') && (word.includes('/') || EXTENSION_RE.test(word));
}

/** Path-like operands of a check command: non-flag words containing `/` or a file extension. */
export function commandPaths(command) {
  if (typeof command !== 'string') return [];
  return shellWords(command)
    .filter((w) => !w.startsWith('-'))
    .map((w) => w.replace(ENV_ASSIGN_RE, '').replace(TRAILING_OPERATOR_RE, ''))
    .filter(looksLikePath);
}

/** R29: a Frozen list is required, and every path a check command names must be covered by it. */
export function lintFrozen(parse) {
  if (!parse || parse.ok === false) return [];
  const frozen = listField(parse, 'Frozen');
  if (frozen.length === 0) {
    return [fail(fieldLine(parse, 'Frozen'), 'R29', 'spec has no Frozen: list covering the files its checks need')];
  }
  const failures = [];
  for (const check of parse.checks) {
    for (const path of commandPaths(check.command)) {
      if (!coveredBy(path, frozen)) {
        failures.push(fail(check.line, 'R29', `check ${check.id} names path "${path}" not covered by Frozen: ${frozen.join(', ')}`));
      }
    }
  }
  return failures;
}

const CD_STEP_RE = /(^|&&|\|\||[;|\n(])\s*cd(\s|$)/;

/** A check command that changes directory is a drafting slip: checks run from the repository root. */
export function lintCheckCd(parse) {
  if (!parse || parse.ok === false) return [];
  return parse.checks
    .filter((check) => typeof check.command === 'string' && CD_STEP_RE.test(check.command))
    .map((check) => fail(check.line, 'R1', `check ${check.id} contains a cd step; checks run from the repository root, so use repository-relative paths and no cd`));
}

/** A Scope entry listed in Frozen (or covered by a Frozen entry) can never be edited. */
export function lintScopeFrozenOverlap(parse) {
  if (!parse || parse.ok === false) return [];
  const frozen = listField(parse, 'Frozen');
  if (frozen.length === 0) return [];
  const line = fieldLine(parse, 'Scope');
  return listField(parse, 'Scope')
    .filter((entry) => coveredBy(entry, frozen))
    .map((entry) => fail(line, 'R2', `"${entry}" is in both Scope and Frozen; a frozen file can never be edited, so remove it from one`));
}

// ---- Review budget and Edits-tests lint (M2 R2, R3) ----

const POSITIVE_INT_RE = /^[1-9]\d*$/;

function lintConfig(options) {
  if (options.config) return { config: options.config };
  try {
    return { config: loadGateConfig() };
  } catch (e) {
    return { error: e.message };
  }
}

/** PRD R33: `Review budget:` is `default` or a positive integer no larger than the size's limit. */
export function lintReviewBudget(parse, options = {}) {
  if (!parse || parse.ok === false || !parse.fields['Review budget']) return [];
  const raw = fieldValue(parse, 'Review budget').trim();
  const line = fieldLine(parse, 'Review budget');
  if (raw.toLowerCase() === 'default') return [];
  if (!POSITIVE_INT_RE.test(raw)) return [fail(line, 'R33', `Review budget "${raw}" must be "default" or a positive integer`)];
  const { config, error } = lintConfig(options);
  if (error) return [fail(line, 'R33', `Review budget cannot be checked: ${error}`)];
  const size = computeSize(parse).size;
  const limit = size === 'small' ? config.reviewBudget.small : config.reviewBudget.hardCap;
  return Number(raw) > limit ? [fail(line, 'R33', `Review budget ${raw} exceeds the ${size} limit of ${limit}`)] : [];
}

function lintRunConfig(options) {
  if (options.runConfig) return { runConfig: options.runConfig };
  try {
    return { runConfig: loadRunConfig() };
  } catch (e) {
    return { error: e.message };
  }
}

/** PRD R13 (M4a R2): `Budget:` is `default` or $/minutes parts, within the size's limit. */
export function lintBudget(parse, options = {}) {
  if (!parse || parse.ok === false || !parse.fields.Budget) return [];
  const line = fieldLine(parse, 'Budget');
  const budget = parseBudget(fieldValue(parse, 'Budget'));
  if (!budget.ok) return [fail(line, 'R13', budget.error)];
  if (budget.usd === undefined && budget.minutes === undefined) return [];
  const { runConfig, error } = lintRunConfig(options);
  if (error) return [fail(line, 'R13', `Budget cannot be checked: ${error}`)];
  const size = computeSize(parse).size;
  const limit = runConfig.ceilings[size === 'small' ? 'small' : 'hardCap'];
  const over = [];
  if (budget.usd > limit.usd) over.push(`$${budget.usd} exceeds the ${size} limit of $${limit.usd}`);
  if (budget.minutes > limit.minutes) over.push(`${budget.minutes} min exceeds the ${size} limit of ${limit.minutes} min`);
  return over.map((message) => fail(line, 'R13', `Budget ${message}`));
}

/** PRD R35: every Edits-tests entry must be a normalisable repo-relative path. */
export function lintEditsTests(parse) {
  if (!parse || parse.ok === false) return [];
  const line = fieldLine(parse, 'Edits-tests');
  return listField(parse, 'Edits-tests').flatMap((entry) => {
    const n = normalisePath(entry);
    return n.ok ? [] : [fail(line, 'R35', `Edits-tests entry "${entry}" is invalid: ${n.error}`)];
  });
}

function isExistingFile(root, entry) {
  try {
    return statSync(join(root, entry)).isFile();
  } catch {
    return false;
  }
}

/** R35: an existing test file in Scope must be declared under Edits-tests (unless Frozen). */
export function lintEditsExistingTests(parse, options = {}) {
  if (!parse || parse.ok === false) return [];
  const root = options.root || process.cwd();
  const candidates = listField(parse, 'Scope').filter((e) => !hasWildcard(e) && !e.endsWith('/') && normalisePath(e).ok && isExistingFile(root, e));
  if (candidates.length === 0) return [];
  const { config, error } = lintConfig(options);
  if (error) return [];
  const frozen = listField(parse, 'Frozen');
  const declared = listField(parse, 'Edits-tests');
  const line = fieldLine(parse, 'Scope');
  return candidates
    .filter((e) => coveredBy(e, config.testPaths) && !coveredBy(e, frozen) && !coveredBy(e, declared))
    .map((e) => fail(line, 'R35', `Scope names existing test file "${e}" that is not listed under Edits-tests`));
}

/**
 * All static lints (R3, R4, R5, R29, plus Review budget and Edits-tests), ordered by line.
 * A parse failure returns just its failures. `options.config` overrides the gate config used
 * to bound Review budget; by default v3/gate.config.json is loaded, and only when needed.
 */
export function lintStatic(parse, options = {}) {
  if (!parse || parse.ok === false) return lintStructure(parse);
  const all = [
    ...lintStructure(parse), ...lintCategories(parse), ...lintSize(parse), ...lintFrozen(parse),
    ...lintReviewBudget(parse, options), ...lintBudget(parse, options), ...lintEditsTests(parse), ...lintEditsExistingTests(parse, options),
    ...lintCheckCd(parse), ...lintScopeFrozenOverlap(parse),
  ];
  return all.map((f, i) => ({ f, i })).sort((a, b) => a.f.line - b.f.line || a.i - b.i).map(({ f }) => f);
}
