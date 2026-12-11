// The line-level weakening signals (M2 R6), in one file so they are easy to review and extend.
// Heuristic by design: a regex over added lines; false negatives are accepted (PRD Q8 stance).
// File-level signals (a pre-existing test edited or deleted) and lowered thresholds are structural
// and live in weaken.js.

export const SIGNALS = Object.freeze([
  {
    id: 'skip-marker',
    pattern: /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo)\b|\b(?:xit|xdescribe|xtest)\s*\(|@(?:pytest\.mark|unittest)\.skip|\bpytest\.skip\s*\(/,
  },
  {
    id: 'suppression',
    pattern: /eslint-disable|@ts-(?:ignore|expect-error|nocheck)|#\s*noqa\b|#\s*type:\s*ignore|#\s*pylint:\s*disable|\/\/\s*nolint\b|#\[allow\(/,
  },
]);

/** Config keys whose numeric value is a bar that must not be lowered (M2 Assumptions). */
export const THRESHOLD_KEY_PATTERN = /threshold|coverage|min/i;
