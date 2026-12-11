// Reviewable lines (M2 R4; PRD R32): what a human has to read, not what the diff stat says.

import { coveredBy } from './paths.js';
import { resolveObject } from './git.js';
import { nameStatus, numstat } from './diff.js';

const WHOLE_FILE_LINES = 1; // a deleted file or a binary change is read as one item

function excludeReason(entry, { frozen, specPath, config }) {
  if (specPath && entry.path === specPath) return 'spec';
  if (coveredBy(entry.path, frozen)) return 'frozen';
  if (coveredBy(entry.path, config.generatedPaths)) return 'generated';
  if (entry.status === 'A' && coveredBy(entry.path, config.testPaths)) return 'new-test';
  return null;
}

function countLines(entry, stat) {
  if (entry.status === 'D') return WHOLE_FILE_LINES;
  if (!stat) return 0;
  return stat.binary ? WHOLE_FILE_LINES : stat.added + stat.deleted;
}

/**
 * Added plus deleted lines between two commits (or trees), with renames detected.
 * Excludes the spec, Frozen paths, generated paths, and test files that did not exist at `snapshot`.
 * @param {{ repo: string, snapshot: string, head: string, frozen?: string[], specPath?: string|null,
 *           config: {generatedPaths: string[], testPaths: string[]} }} opts
 * @returns {{ total: number, perFile: Array<{path: string, lines: number}>, excluded: Array<{path: string, reason: string}> }}
 */
export function reviewableLines({ repo, snapshot, head, frozen = [], specPath = null, config }) {
  const base = resolveObject(repo, snapshot);
  const tip = resolveObject(repo, head);
  const stats = numstat(repo, base, tip);
  const result = { total: 0, perFile: [], excluded: [] };
  for (const entry of nameStatus(repo, base, tip)) {
    const reason = excludeReason(entry, { frozen, specPath, config });
    if (reason) {
      result.excluded.push({ path: entry.path, reason });
      continue;
    }
    const lines = countLines(entry, stats.get(entry.path));
    if (lines === 0) continue;
    result.perFile.push({ path: entry.path, lines });
    result.total += lines;
  }
  return result;
}
