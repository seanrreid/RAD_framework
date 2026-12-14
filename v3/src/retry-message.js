// The message that goes back to the same session when the end gate rejects an attempt (M4c-1 R10; PRD R19, R34).
// Pure: built from the gate's own failures, so the session sees what the gate saw.

const INDENT = '    ';

function checkFailure(f, commands) {
  const lines = [`- check ${f.id} failed (exit ${f.exit}): ${commands?.[f.id] ?? '(command unknown)'}`];
  if (f.detail) lines.push(...String(f.detail).trimEnd().split('\n').map((l) => `${INDENT}| ${l}`));
  return lines;
}

function overBudget(gate) {
  const over = gate.reviewableLines - gate.budget;
  const lines = [`- the diff is ${gate.reviewableLines} reviewable lines and the budget is ${gate.budget}: ${over} too many. Shrink it. Per file:`];
  for (const file of gate.perFile ?? []) lines.push(`${INDENT}${file.path}: ${file.lines}`);
  return lines;
}

function describe(f, gate, commands) {
  switch (f.reason) {
    case 'check-failed': return checkFailure(f, commands);
    case 'out-of-scope': return [`- ${f.path} is outside the spec's Scope: revert or remove that change.`];
    case 'unlisted-deletion': return [`- ${f.path} was deleted but the spec's Deletes list does not allow it: restore it.`];
    case 'over-review-budget': return overBudget(gate);
    case 'weakening': return [`- ${f.signal} in ${f.path}: a check was weakened or a suppression added. Undo it.`];
    case 'decision-log': return [`- the decision log is ${f.problem}: write what you chose beyond the rules and what you ruled out.`];
    case 'empty-diff': return ['- the end gate saw no changes: make the change the spec asks for.'];
    case 'spec-lint': return [`- the spec failed lint: ${f.detail}`];
    default: return [`- ${f.reason}${f.detail ? `: ${f.detail}` : ''}`];
  }
}

/**
 * @param {{attempt: number, max: number, gate: {failures: object[], perFile?: object[], reviewableLines: number, budget: number},
 *   commands?: Record<string, string>}} input  `attempt` is the one that failed, `max` the attempts allowed in all
 */
export function buildRetryMessage({ attempt, max, gate, commands }) {
  const lines = [`The end gate rejected attempt ${attempt} of ${max}. Fix every problem below, then finish again.`, ''];
  for (const failure of gate.failures) lines.push(...describe(failure, gate, commands));
  lines.push('', 'Run the checks yourself to confirm they pass, update your decision log if your choices changed, and reply when done.');
  return lines.join('\n');
}
