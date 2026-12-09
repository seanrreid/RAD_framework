/**
 * deliver-finish.js — the real finish port behind `rad deliver`'s Finish
 * phase: mark the plan complete before the deliver PR opens, and record the
 * pr-opened event after it.
 *
 * beforePr, in order: refuse unless HEAD is on the work branch with nothing
 * staged; set the plan header `Status: complete` and add `Completed-At:` right
 * after it (an existing Completed-At is kept, so a rerun keeps the first
 * completion time); then commit plan + events log + execution logs, push, and
 * label `review` via publishPlanChange. afterPr: same refusal check, then
 * commit/push/label the events log and execution logs.
 *
 * The push is required, not gated by RAD_SYNC: the deliver PR is opened from
 * origin's work branch, so an unpushed finish commit would be missing from it.
 * Safe to repeat: each step checks before it acts, so a rerun with nothing new
 * commits nothing, pushes nothing, and only re-applies the label.
 *
 * afterLand (the landed path, in place of afterPr): same refusal check, then
 * commit the events log and execution logs with subject `record landed` and push
 * HEAD to the base branch with a plain fast-forward push — never forced, and no
 * `review` label (no PR exists). A rerun with nothing new commits nothing and
 * the push is then a no-op.
 *
 * afterPr and afterLand run after the spine has recorded the delivery marker
 * (pr-opened / landed), so a failure is never an event in the spine — it comes back as `{ ok: false, detail }` for the
 * caller to report. Every git call is an args array through the injected `sh`.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { requirePublishReady, publishPlanChange } from './branch-publish.js';
import { setPlanStatus, planIssueNumber, planHeaderValue, upsertPlanHeader } from './plan-commit.js';

const COMPLETE = 'complete';
const COMPLETED_AT = 'Completed-At';
const REVIEW_LABEL = 'review';
const PUBLISH_VERB = 'rad deliver';
const OK_EXIT = 0;
const PR_OPENED = 'pr-opened';
const LANDED = 'landed';
const REQUIRED_STRINGS = ['root', 'feature', 'planPath', 'workBranch'];
/** Where the run's execution logs live, relative to the run root. */
const EXECUTION_LOG_DIR = '.agents/logs';
/** The date suffix of an execution log's name: `<feature>-YYYY-MM-DD.md`. */
const LOG_DATE_SUFFIX = String.raw`-\d{4}-\d{2}-\d{2}\.md$`;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/** A runtime failure; its message is the result's `detail`. */
class FinishStop extends Error {}

function eventsPath(feature) {
  return `.agents/state/${feature}/events.jsonl`;
}

/**
 * The run's execution logs — exactly `.agents/logs/<feature>-YYYY-MM-DD.md`,
 * so a longer feature sharing the prefix never matches — as explicit
 * root-relative paths in sorted order, never a glob handed to git.
 * A missing logs directory means no logs: [].
 */
export function executionLogPaths(root, feature) {
  const dir = join(root, EXECUTION_LOG_DIR);
  if (!existsSync(dir)) return [];
  const exact = new RegExp(`^${feature.replace(REGEX_SPECIALS, '\\$&')}${LOG_DATE_SUFFIX}`);
  return readdirSync(dir)
    .filter((name) => exact.test(name))
    .sort()
    .map((name) => `${EXECUTION_LOG_DIR}/${name}`);
}

/** The commit message: subject, blank line, Plan line, Issue line (omitted when null). */
function finishMessage(feature, subject, planPath, issue) {
  const body = [`Plan: ${planPath}`];
  if (issue !== null) body.push(`Issue: ${issue}`);
  return `deliver(${feature}): ${subject}\n\n${body.join('\n')}`;
}

function readPlan(root, planPath) {
  try {
    return readFileSync(join(root, planPath), 'utf8');
  } catch (err) {
    throw new FinishStop(`cannot read ${planPath}: ${err.message}`);
  }
}

/** Status: complete plus Completed-At (first completion time kept); writes only on change. */
function markComplete(root, planPath) {
  const text = readPlan(root, planPath);
  try {
    let next = setPlanStatus(text, COMPLETE);
    if (planHeaderValue(next, COMPLETED_AT) === null) {
      next = upsertPlanHeader(next, COMPLETED_AT, new Date().toISOString(), { after: 'Status' });
    }
    if (next !== text) writeFileSync(join(root, planPath), next);
    return next;
  } catch (err) {
    throw new FinishStop(`cannot mark ${planPath} ${COMPLETE}: ${err.message}`);
  }
}

/**
 * publishPlanChange runs `git add -- <paths>`, which fails on a path that is
 * neither on disk nor tracked. A plan finishing before any event was written
 * has no events log yet, so only paths present on disk are published.
 */
function presentPaths(root, paths) {
  return paths.filter((p) => existsSync(join(root, p)));
}

function publish(opts, paths, subject, text) {
  const { sh, root, feature, planPath, workBranch } = opts;
  const issue = planIssueNumber(text);
  const result = publishPlanChange(sh, root, {
    verb: PUBLISH_VERB,
    branch: workBranch,
    paths,
    message: finishMessage(feature, subject, planPath, issue),
    issue,
    labelStatus: REVIEW_LABEL,
  });
  if (result.code !== OK_EXIT) throw new FinishStop(result.message);
  return { committed: result.committed, pushed: result.pushed };
}

function requireReady(opts) {
  const refusal = requirePublishReady(opts.sh, opts.root, opts.workBranch);
  if (refusal !== null) throw new FinishStop(refusal);
}

function runBeforePr(opts) {
  requireReady(opts);
  const text = markComplete(opts.root, opts.planPath);
  const logs = executionLogPaths(opts.root, opts.feature);
  const paths = presentPaths(opts.root, [opts.planPath, eventsPath(opts.feature), ...logs]);
  return publish(opts, paths, 'mark plan complete', text);
}

/** Refuse unless HEAD is ready, and return the events log + execution logs to publish. */
function markerPaths(opts, marker) {
  requireReady(opts);
  const events = eventsPath(opts.feature);
  // The marker was just recorded, so a missing log is an anomaly: fail closed.
  if (!existsSync(join(opts.root, events))) throw new FinishStop(`${events} is missing; ${marker} cannot be published`);
  return [events, ...executionLogPaths(opts.root, opts.feature)];
}

function runAfterPr(opts) {
  const paths = markerPaths(opts, PR_OPENED);
  return publish(opts, paths, `record ${PR_OPENED}`, readPlan(opts.root, opts.planPath));
}

/** Run one git call through `sh`; a non-zero exit becomes a FinishStop naming `what`. */
function gitOrFinishStop(opts, args, what) {
  const res = opts.sh('git', args, { cwd: opts.root });
  if (res.status !== OK_EXIT) {
    const detail = String(res.stderr ?? res.stdout ?? '').trim();
    throw new FinishStop(`${what} failed (git ${args[0]} exited ${res.status})${detail ? `: ${detail}` : ''}`);
  }
  return String(res.stdout ?? '').trim();
}

/** Commit `paths` only when they changed; returns whether it committed. */
function commitMarkerPaths(opts, paths, message) {
  const changed = gitOrFinishStop(opts, ['status', '--porcelain', '--', ...paths], 'checking the landed records');
  if (changed === '') return false;
  gitOrFinishStop(opts, ['add', '--', ...paths], 'staging the landed records');
  gitOrFinishStop(opts, ['commit', '-q', '-m', message, '--', ...paths], 'committing the landed records');
  return true;
}

function runAfterLand(opts) {
  if (typeof opts.baseBranch !== 'string' || opts.baseBranch.trim() === '') {
    throw new FinishStop('makeFinishPort: baseBranch is required to publish a landed run');
  }
  const paths = markerPaths(opts, LANDED);
  const issue = planIssueNumber(readPlan(opts.root, opts.planPath));
  const committed = commitMarkerPaths(opts, paths, finishMessage(opts.feature, `record ${LANDED}`, opts.planPath, issue));
  // Plain fast-forward push: a rejection leaves the remote unchanged and is reported, never forced.
  gitOrFinishStop(opts, ['push', '-q', 'origin', `HEAD:${opts.baseBranch}`], `pushing the landed records to ${opts.baseBranch}`);
  return { committed, pushed: true };
}

/** Wrap a step: FinishStop becomes `{ ok: false, detail }`; anything else rethrows. */
function asPortStep(run, opts) {
  return async () => {
    try {
      return { ok: true, data: run(opts) };
    } catch (err) {
      if (!(err instanceof FinishStop)) throw err;
      return { ok: false, detail: err.message };
    }
  };
}

/** Programmer errors (not runtime failures) surface at construction. */
function requirePortOptions(opts) {
  if (opts === null || typeof opts !== 'object') throw new TypeError('makeFinishPort: options object is required');
  if (typeof opts.sh !== 'function') throw new TypeError('makeFinishPort: sh must be a function');
  for (const key of REQUIRED_STRINGS) {
    if (typeof opts[key] !== 'string' || opts[key].trim() === '') throw new TypeError(`makeFinishPort: ${key} is required`);
  }
}

/**
 * Build the finish port.
 *
 * @param {{ sh: Function, root: string, feature: string, planPath: string, workBranch: string, baseBranch?: string }} opts
 *   - sh: `(cmd, args, { cwd }) => { status, stdout, stderr }`
 *   - planPath: the plan doc, relative to `root`
 *   - baseBranch: the default branch afterLand pushes to (required only by afterLand)
 * @returns {{ beforePr: () => Promise<FinishResult>, afterPr: () => Promise<FinishResult>, afterLand: () => Promise<FinishResult> }}
 *   where FinishResult is `{ ok: true, data: { committed: boolean, pushed: boolean } } | { ok: false, detail: string }`
 */
export function makeFinishPort(opts) {
  requirePortOptions(opts);
  return {
    beforePr: asPortStep(runBeforePr, opts),
    afterPr: asPortStep(runAfterPr, opts),
    afterLand: asPortStep(runAfterLand, opts),
  };
}
