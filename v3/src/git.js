// Thin git wrapper. Every failure, including git not being runnable, is a thrown GitError.

import { spawnSync } from 'node:child_process';

const MAX_BUFFER = 256 * 1024 * 1024;
// quotepath off keeps non-ASCII paths literal; hooksPath off stops a caller's global hooks from running.
const BASE_ARGS = ['-c', 'core.quotepath=false', '-c', 'core.hooksPath=/dev/null'];

export class GitError extends Error {}

/** Run git in `cwd` and return stdout. Throws GitError on spawn failure or a non-zero exit. */
export function git(cwd, args) {
  const r = spawnSync('git', [...BASE_ARGS, ...args], { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (r.error) throw new GitError(`git could not run: ${r.error.message}`);
  if (r.status !== 0) throw new GitError(`git ${args.join(' ')} failed: ${r.stderr.trim() || `exit ${r.status}`}`);
  return r.stdout;
}

/** Resolve a ref to an object id (commit or tree). Throws GitError when it does not exist. */
export function resolveObject(repo, ref) {
  if (typeof ref !== 'string' || ref === '') throw new GitError('empty ref');
  try {
    return git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref]).trim();
  } catch (e) {
    if (e instanceof GitError && /could not run/.test(e.message)) throw e;
    throw new GitError(`unknown ref: ${ref}`);
  }
}

/** Resolve a ref to a commit id. Throws GitError when it is missing or not a commit. */
export function resolveCommit(repo, ref) {
  return resolveObject(repo, typeof ref === 'string' ? `${ref}^{commit}` : ref);
}
