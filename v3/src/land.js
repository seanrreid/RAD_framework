// rad-run land (M5b; PRD R39): the one step that pushes. One squashed commit on main whose message is the delivery
// evidence. It refuses and changes nothing unless everything is exactly as expected, never rebases or resolves,
// pushes once, and runs no hook or other repository code (every git call here has hooks off and no fsmonitor).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendEvent, readEvents } from './events.js';
import { git, GitError } from './git.js';
import { runDir } from './launch.js';
import { openRuns } from './queue.js';
import { loadRunsRoot } from './run-config.js';

const TARGET_BRANCH = 'main';
const REMOTE = 'origin';
const NO_CODE = ['-c', 'core.fsmonitor=false', '-c', 'gc.auto=0'];
const MAX_BUFFER = 256 * 1024 * 1024;

const refuse = (reason, detail) => ({ ok: false, reason, detail });
const gitQuiet = (cwd, args) => {
  try { return git(cwd, [...NO_CODE, ...args]).trim(); } catch (e) { if (e instanceof GitError) return null; throw e; }
};
const paths = (repo, from, to) => git(repo, [...NO_CODE, 'diff', '--name-only', '-z', '--no-renames', from, to]).split('\0').filter(Boolean);

/** The first `# ` heading of the spec at the snapshot, else the spec's path. */
function subjectOf(repo, snapshot, spec) {
  const text = git(repo, [...NO_CODE, 'show', `${snapshot}:${spec}`]);
  const heading = text.split('\n').find((line) => line.startsWith('# '));
  return heading ? heading.slice(2).trim() : spec;
}

/** Every precondition that needs only reads; returns a refusal or the facts the landing needs. */
function inspect({ repo, spec, run, config }) {
  if (process.env.RAD_RUN_DIR) return refuse('inside-session', 'landing is a human step and cannot run inside a model session');
  const events = readEvents(repo, spec);
  const end = events.find((e) => e.type === 'run-end' && e.runId === run);
  if (!end) return refuse('no-run', `no finished run ${run} in the log of ${spec}`);
  if (!openRuns(repo).some((r) => r.runId === run)) return refuse('not-open', `${run} is not waiting for review`);
  if (gitQuiet(repo, ['symbolic-ref', '--short', 'HEAD']) !== TARGET_BRANCH) return refuse('not-on-main', `${TARGET_BRANCH} is not checked out`);
  if (gitQuiet(repo, ['status', '--porcelain', '--untracked-files=no']) !== '') return refuse('dirty', 'tracked files have changes');
  if (gitQuiet(repo, ['remote', 'get-url', REMOTE]) === null) return refuse('no-remote', `no remote named ${REMOTE}`);
  const dir = runDir(repo, run, loadRunsRoot(config));
  const work = join(dir, 'work');
  if (!existsSync(work)) return refuse('no-workspace', `no workspace at ${work}`);
  if (gitQuiet(work, ['rev-parse', '--verify', '--quiet', `refs/heads/rad/${run}`]) !== end.head) return refuse('head-moved', `rad/${run} is not at the delivered head`);
  const evidencePath = join(dir, 'evidence.md');
  const evidence = existsSync(evidencePath) ? readFileSync(evidencePath, 'utf8') : '';
  if (evidence.trim() === '') return refuse('no-evidence', `${evidencePath} is missing or empty`);
  const start = events.find((e) => e.type === 'run-start' && e.runId === run);
  return { ok: true, head: end.head, work, evidence, snapshot: start.snapshot };
}

/** Bring the run's objects in without creating a ref, then check the base. Returns a refusal or the new tree. */
function planTree({ repo, spec, run, snapshot, head, work }) {
  git(repo, [...NO_CODE, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', work, `refs/heads/rad/${run}`]);
  const tip = git(repo, ['rev-parse', `refs/heads/${TARGET_BRANCH}`]).trim();
  if (tip !== snapshot) {
    if (gitQuiet(repo, ['merge-base', '--is-ancestor', snapshot, tip]) === null) return refuse('main-moved', `${TARGET_BRANCH} is not a descendant of the run's base`);
    const moved = new Set(paths(repo, snapshot, tip));
    const overlap = paths(repo, snapshot, head).filter((p) => moved.has(p));
    if (overlap.length > 0) return refuse('main-moved', `${TARGET_BRANCH} changed paths the run changed: ${overlap.join(', ')}`);
  }
  if (git(repo, ['rev-parse', `${head}^{tree}`]).trim() === git(repo, ['rev-parse', `${snapshot}^{tree}`]).trim()) return refuse('empty', 'the run changed nothing');
  const merged = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...NO_CODE, 'merge-tree', '--write-tree', `--merge-base=${snapshot}`, tip, head], { cwd: repo, encoding: 'utf8' });
  if (merged.status !== 0) return refuse('main-moved', `${TARGET_BRANCH} and the run do not combine cleanly`);
  return { ok: true, tip, tree: merged.stdout.split('\n')[0].trim(), subject: subjectOf(repo, snapshot, spec) };
}

const identityOrThrow = (repo) => {
  for (const which of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    if (gitQuiet(repo, ['var', which]) === null) throw new Error('no git identity is configured: set user.name and user.email; nothing was changed');
  }
};

function commitTree(repo, { tree, tip, message }) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...NO_CODE, 'commit-tree', tree, '-p', tip, '-F', '-'], { cwd: repo, input: message, encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (r.status !== 0) throw new Error(`git commit-tree failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Push once, without force; the environment passes through unchanged because this is the credentialed step. */
function pushOnce(repo, commit) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...NO_CODE, 'push', '-q', REMOTE, `${commit}:refs/heads/${TARGET_BRANCH}`], { cwd: repo, encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (r.error) throw new Error(`git push could not run: ${r.error.message}`);
  return r.status === 0 ? null : (r.stderr.trim() || `exit ${r.status}`);
}

/**
 * Land a delivered run on main (M5b R1-R10).
 * @returns {{ok: true, event: object} | {ok: false, reason: string, detail: string}}
 * @throws on anything unexpected, after which nothing was changed unless the message says the push happened
 */
export function landRun({ repo, spec, run, config }) {
  const facts = inspect({ repo, spec, run, config });
  if (!facts.ok) return facts;
  const plan = planTree({ repo, spec, run, ...facts });
  if (!plan.ok) return plan;
  identityOrThrow(repo);
  const commit = commitTree(repo, { tree: plan.tree, tip: plan.tip, message: `${plan.subject}\n\n${facts.evidence}` });
  const failure = pushOnce(repo, commit);
  if (failure) return refuse('push-failed', failure);
  try {
    git(repo, [...NO_CODE, 'merge', '-q', '--ff-only', commit]);
  } catch (e) {
    throw new Error(`the push of ${commit} succeeded but moving local ${TARGET_BRANCH} failed (${e.message}); no landed event was recorded`);
  }
  return { ok: true, event: appendEvent(repo, spec, { type: 'landed', runId: run, spec, commit }) };
}
