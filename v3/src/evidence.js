// The delivery evidence (M5a R1-R9; PRD R20, R38): one markdown document a reviewer reads top to bottom.
// Pure and deterministic: no clock, no randomness. The decision log goes in verbatim, inside a fence that
// nothing in the log can close, so model-written text cannot change the structure around it.

import { computeSize } from './lint-static.js';

const MIN_FENCE = 3;
const NONE = '-';
const SECONDS_PER_MINUTE = 60;
const MS_PER_SECOND = 1000;
const COST_DECIMALS = 4;
const BACKTICK = '`';

/** A table cell: one line, with pipes escaped. Empty becomes a dash. */
function cell(value) {
  const text = String(value ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();
  return text === '' ? NONE : text;
}

const row = (cells) => `| ${cells.map(cell).join(' | ')} |`;
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');
const list = (items) => (items.length === 0 ? NONE : items.join(', '));

function requireArray(value, name) {
  if (!Array.isArray(value)) throw new Error(`evidence: gate.${name} must be an array`);
  return value;
}

/** The log between fences longer than any run of backticks inside it. */
function fenced(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = BACKTICK.repeat(Math.max(MIN_FENCE, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

function findings(gate) {
  const tamper = requireArray(gate.tamper, 'tamper').map((t) => `- tamper: ${t.kind} ${t.path}`);
  const weakening = requireArray(gate.findings, 'findings').map(
    (f) => `- weakening (declared): ${f.signal} in ${f.path}${f.line === undefined ? '' : `:${f.line}`}`,
  );
  const all = [...tamper, ...weakening];
  return all.length === 0 ? 'none' : all.join('\n');
}

const idNumber = (id) => Number(id.slice(1));

/** One row per rule, in spec order: the checks citing it, the edge cases they cite, and the verdict. */
function traceMatrix(spec, exits) {
  const rows = spec.rules.map((rule) => {
    const checks = spec.checks.filter((c) => c.cites.includes(rule.id));
    const edges = [...new Set(checks.flatMap((c) => c.cites.filter((id) => /^E\d+$/.test(id))))].sort((a, b) => idNumber(a) - idNumber(b));
    const verdict = checks.length === 0 ? 'no check' : checks.every((c) => exits.get(c.id) === 0) ? 'pass' : 'FAIL';
    return [rule.id, rule.text, list(checks.map((c) => c.id)), list(edges), verdict];
  });
  return table(['Rule', 'Text', 'Checks', 'Edge cases', 'Result'], rows);
}

function clock(ms) {
  const seconds = Math.floor(Math.max(0, ms) / MS_PER_SECOND);
  return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m${String(seconds % SECONDS_PER_MINUTE).padStart(2, '0')}s`;
}

function spendAndAttempts(attempts, spend) {
  const t = spend.tokens;
  const cost = typeof spend.costUsd === 'number' ? `$${spend.costUsd.toFixed(COST_DECIMALS)}` : 'unknown';
  const rows = attempts.map((a) => [a.attempt, a.outcome, a.pass ? 'yes' : 'no', a.reviewableLines ?? NONE, list(a.failures ?? []), a.model ?? NONE]);
  return [
    `- Cost: ${cost}`,
    `- Tokens: input ${t.input}, output ${t.output}, cache-write ${t.cacheCreation}, cache-read ${t.cacheRead}`,
    `- Time: ${clock(spend.durationMs)}`,
    `- Attempts: ${attempts.length}`,
    '',
    table(['Attempt', 'Outcome', 'Passed', 'Lines', 'Failures', 'Model'], rows),
  ].join('\n');
}

/**
 * @param {{runId: string, spec: object, decisionLog: string, gate: {checks: Array, tamper: Array, findings: Array,
 *   reviewableLines: number, budget: number}, attempts: Array, spend: {costUsd: number|null, tokens: object, durationMs: number}}} input
 *   `spec` is a parseSpec result; `gate` is the end gate's result for the passing attempt.
 * @returns {string} markdown
 * @throws when the spec has no Intent, the decision log is missing or empty, or the gate result is malformed
 */
export function buildEvidence({ runId, spec, decisionLog, gate, attempts, spend }) {
  const intent = spec?.fields?.Intent?.value;
  if (typeof intent !== 'string' || intent.trim() === '') throw new Error('evidence: the spec has no Intent');
  if (typeof decisionLog !== 'string' || decisionLog.trim() === '') throw new Error('evidence: the decision log is missing or empty');
  if (gate === null || typeof gate !== 'object') throw new Error('evidence: no gate result');
  const exits = new Map(requireArray(gate.checks, 'checks').map((c) => [c.id, c.exit]));
  const size = computeSize(spec).size;
  const sections = [
    ['Intent', intent],
    ['Decision log', fenced(decisionLog)],
    ['Findings', findings(gate)],
    ['Review size', [`- Reviewable lines: ${gate.reviewableLines}`, `- Cap in force: ${gate.budget}`, `- Size: ${size}`].join('\n')],
    ['Trace matrix', traceMatrix(spec, exits)],
    ['Check results', table(['Check', 'Command', 'Exit'], spec.checks.map((c) => [c.id, c.command, exits.get(c.id) ?? NONE]))],
    ['Spend and attempts', spendAndAttempts(attempts, spend)],
  ];
  return [`# Evidence for run ${runId}`, ...sections.flatMap(([name, body]) => ['', `## ${name}`, '', body]), ''].join('\n');
}
