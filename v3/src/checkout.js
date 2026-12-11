// A throwaway checkout of the head commit, so the gate never touches the caller's repository (M2 R8).
// A local clone writes nothing to the source repo (no worktree metadata, no refs, no config).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { git, GitError } from './git.js';
import { nameStatus } from './diff.js';
import { coveredBy } from './paths.js';

const TEMP_PREFIX = 'rad-gate-';
const TAMPER_KIND = { M: 'modified', T: 'modified', D: 'deleted', A: 'added' };
const RESTORED = new Set(['modified', 'deleted']);

/** Make sure `sha` exists in the clone, fetching it from the source repo when no ref reaches it. */
function ensureCommit(work, source, sha) {
  try {
    git(work, ['cat-file', '-e', `${sha}^{commit}`]);
  } catch (e) {
    if (e instanceof GitError && /could not run/.test(e.message)) throw e;
    git(work, ['fetch', '-q', '--no-tags', source, sha]);
  }
}

/**
 * Clone `repo` into a temp dir and detach at `tip`. `base` is also made available for restores.
 * @returns {{ dir: string, cleanup: () => void }} `dir` is the working directory to run checks in
 */
export function makeCheckout(repo, tip, base) {
  const root = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  const cleanup = () => rmSync(root, { recursive: true, force: true });
  try {
    const source = resolve(repo);
    const work = join(root, 'work');
    git(root, ['clone', '-q', '--no-checkout', '--', source, work]);
    for (const sha of [tip, base]) ensureCommit(work, source, sha);
    git(work, ['checkout', '-q', '--detach', tip]);
    return { dir: work, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/**
 * Restore every modified or deleted Frozen file from `base` into the checkout, before any check
 * runs, and list what the head did to the Frozen tree (R9). Added files are reported, not removed.
 * @returns {Array<{kind: 'modified'|'deleted'|'added', path: string}>}
 */
export function restoreFrozen({ repo, work, base, tip, frozen }) {
  const tamper = nameStatus(repo, base, tip, { renames: false })
    .filter((e) => coveredBy(e.path, frozen) && TAMPER_KIND[e.status])
    .map((e) => ({ kind: TAMPER_KIND[e.status], path: e.path }));
  const restore = tamper.filter((t) => RESTORED.has(t.kind)).map((t) => t.path);
  if (restore.length > 0) git(work, ['checkout', '-q', base, '--', ...restore]);
  return tamper;
}
