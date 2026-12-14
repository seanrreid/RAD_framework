// The decision log (M4b R9; PRD R38): a file the session writes outside the repository tree. Only its
// structure is judged here; whether the decisions are right is the human's call.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const decisionLogPath = (runDir) => join(runDir, 'decision-log.md');

/** `missing` (no such file), `empty` (only whitespace), or null when there is something to read. */
export function decisionLogProblem(path) {
  try {
    if (!statSync(path).isFile()) return 'missing';
    return readFileSync(path, 'utf8').trim() === '' ? 'empty' : null;
  } catch {
    return 'missing';
  }
}

/** Size of the log in bytes, 0 when it does not exist. */
export function decisionLogBytes(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
