// Read-only backtest (M2 R16): reviewable lines per commit over a revision range, to calibrate the cap.

import { git } from './git.js';
import { reviewableLines } from './measure.js';

const THRESHOLDS = [100, 400, 1000];
// The empty tree: a root commit is measured against nothing. Same id in every git repository.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function firstParent(repo, sha) {
  const [, parent] = git(repo, ['rev-list', '--parents', '-n', '1', sha]).trim().split(' ');
  return parent ?? EMPTY_TREE;
}

/**
 * Walk the first-parent history of `range`, oldest first, measuring each commit against its first parent.
 * @returns {{ commits: Array<{sha: string, lines: number}>, totals: {commits: number, lines: number}, over: Record<string, number> }}
 */
export function backtest({ repo, range, config }) {
  const shas = git(repo, ['rev-list', '--first-parent', '--reverse', '--end-of-options', range])
    .split('\n').filter(Boolean);
  const commits = shas.map((sha) => ({
    sha,
    lines: reviewableLines({ repo, snapshot: firstParent(repo, sha), head: sha, config }).total,
  }));
  const over = Object.fromEntries(THRESHOLDS.map((t) => [String(t), commits.filter((c) => c.lines > t).length]));
  return {
    commits,
    totals: { commits: commits.length, lines: commits.reduce((n, c) => n + c.lines, 0) },
    over,
  };
}
