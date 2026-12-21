// `rad-run approve` and `rad-run start` (M3 R6-R9; PRD R7-R9, R27, R28).
// Results are { ok: true, event } or { ok: false, reason, detail }; anything unexpected throws.

import { randomBytes } from 'node:crypto';
import { git, GitError, resolveCommit } from './git.js';
import { parseSpec } from './spec.js';
import { lintStatic, computeSize } from './lint-static.js';
import { runChecks, scrubbedEnv, makeThrowawayHome } from './exec.js';
import { readSetup, runSetup } from './setup.js';
import { makeCheckout } from './checkout.js';
import { normalisePath } from './paths.js';
import { specFingerprint } from './fingerprint.js';
import { appendEvent, readEvents } from './events.js';
import { loadQueueCap } from './run-config.js';
import { queueRefusal } from './queue.js';

const DEFAULT_REF = 'HEAD';
const UNKNOWN_USER = 'unknown';

const refuse = (reason, failures) => ({
  ok: false, reason, detail: failures.map((f) => `line ${f.line}: ${f.message}`).join('; '),
});

/** Resolve the ref and read the spec at that commit. Throws on an unknown ref or a missing spec. */
function loadSpec(repo, ref, specPath) {
  const spec = normalisePath(specPath);
  if (!spec.ok) throw new Error(`bad --spec "${specPath}": ${spec.error}`);
  const commit = resolveCommit(repo, ref ?? DEFAULT_REF);
  const parse = parseSpec(git(repo, ['show', `${commit}:${spec.path}`]));
  return { commit, path: spec.path, parse };
}

function approverName(repo) {
  try {
    return git(repo, ['config', 'user.name']).trim() || UNKNOWN_USER;
  } catch (e) {
    if (e instanceof GitError && /could not run/.test(e.message)) throw e;
    return UNKNOWN_USER;
  }
}

/** Record the fingerprint of the spec at `ref` as approved by the human. Idempotent per fingerprint. */
export function approve({ repo, spec: specPath, ref }) {
  const priorEvents = readEvents(repo, specPath);
  const { commit, path, parse } = loadSpec(repo, ref, specPath);
  const lint = lintStatic(parse);
  if (lint.length > 0) return refuse('spec-lint', lint);
  const fingerprint = specFingerprint(repo, commit, path);
  const existing = priorEvents.find((e) => e.type === 'approved' && e.fingerprint === fingerprint);
  if (existing) return { ok: true, event: existing };
  const size = computeSize(parse).size;
  return { ok: true, event: appendEvent(repo, path, { type: 'approved', spec: path, commit, fingerprint, size, by: approverName(repo) }) };
}

/** PRD R7-R9: `normal` needs an approval whose fingerprint equals the current one. */
function approvalProblem(events, fingerprint) {
  const approvals = events.filter((e) => e.type === 'approved');
  if (approvals.some((e) => e.fingerprint === fingerprint)) return null;
  return approvals.length === 0 ? 'not-approved' : 'stale-approval';
}

function executingStage(repo, commit, parse) {
  const checkout = makeCheckout(repo, commit, commit);
  try {
    const home = makeThrowawayHome();
    try {
      const env = scrubbedEnv({ home: home.dir });
      const bad = runSetup(readSetup(repo, commit), { cwd: checkout.dir, env });
      return bad ? { setup: bad } : { red: runChecks(parse, { cwd: checkout.dir, env }) };
    } finally {
      home.cleanup();
    }
  } finally {
    checkout.cleanup();
  }
}

/** Check the review queue, lint both stages, check approval, then record the run snapshot. Launches nothing. */
export function start({ repo, spec: specPath, ref, config }) {
  const full = queueRefusal(repo, loadQueueCap(config));
  if (full) return full;
  const events = readEvents(repo, specPath);
  const { commit, path, parse } = loadSpec(repo, ref, specPath);
  const lint = lintStatic(parse);
  if (lint.length > 0) return refuse('spec-lint', lint);
  const size = computeSize(parse).size;
  const fingerprint = specFingerprint(repo, commit, path);
  if (size === 'normal') {
    const problem = approvalProblem(events, fingerprint);
    if (problem) return { ok: false, reason: problem, detail: `no approval matches fingerprint ${fingerprint}` };
  }
  const red = executingStage(repo, commit, parse);
  if (red.setup) return { ok: false, reason: 'setup-failed', detail: red.setup.detail };
  if (red.red.length > 0) return refuse('exec-lint', red.red);
  const runId = `run-${randomBytes(4).toString('hex')}`;
  return { ok: true, event: appendEvent(repo, path, { type: 'run-start', runId, spec: path, snapshot: commit, fingerprint, size }) };
}
