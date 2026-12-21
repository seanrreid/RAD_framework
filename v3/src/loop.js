// `rad-run run` (M4c-1 R4-R15; PRD R19, R20, R21, R23, R36, R38): launch, judge, retry in the same session, and end
// every run with exactly one `run-end` event. Nothing here pushes, merges or touches the source repository.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.js';
import { parseSpec } from './spec.js';
import { runGate } from './gate.js';
import { appendEvent } from './events.js';
import { prepareRun, invokeSession, writeReport } from './launch.js';
import { buildRetryMessage } from './retry-message.js';
import { decisionLogPath, decisionLogProblem } from './decision-log.js';
import { buildEvidence } from './evidence.js';

const COMMIT_IDENTITY = ['-c', 'user.name=rad', '-c', 'user.email=rad@localhost', '-c', 'commit.gpgsign=false'];
const USD_DECIMALS = 6;

/** Commit every change in the workspace (none, no commit). Returns the head and whether a commit was made. */
function commitWorkspace(work, attempt) {
  const before = git(work, ['rev-parse', 'HEAD']).trim();
  git(work, ['add', '-A']);
  if (git(work, ['status', '--porcelain']).trim() !== '') {
    git(work, [...COMMIT_IDENTITY, 'commit', '-q', '-m', `rad: attempt ${attempt}`]);
  }
  const head = git(work, ['rev-parse', 'HEAD']).trim();
  return { head, committed: head !== before };
}

/** The end gate on the workspace, plus the decision log as one more failure (PRD R38). */
function judge(ctx, head, gateConfig) {
  const gate = runGate({ repo: ctx.work, specPath: ctx.run.spec, snapshot: ctx.run.snapshot, head, configPath: gateConfig });
  const problem = decisionLogProblem(decisionLogPath(ctx.dir));
  if (problem) gate.failures.push({ reason: 'decision-log', problem });
  gate.pass = gate.failures.length === 0;
  return gate;
}

const signatureOf = (failures) => failures.map((f) => `${f.reason}:${f.id ?? f.signal ?? f.path ?? ''}`).sort().join('|');

const specAtSnapshot = (ctx) => parseSpec(git(ctx.work, ['show', `${ctx.run.snapshot}:${ctx.run.spec}`]));

const checkCommands = (ctx) => Object.fromEntries(specAtSnapshot(ctx).checks.map((c) => [c.id, c.command]));

/** Write evidence.md for a delivered run (M5a R10) and return its path. */
function writeEvidence(ctx, { gate, attempts, summary }) {
  const text = buildEvidence({
    runId: ctx.run.runId, spec: specAtSnapshot(ctx), decisionLog: readFileSync(decisionLogPath(ctx.dir), 'utf8'), gate, attempts,
    spend: { costUsd: summary.costUsd, tokens: ctx.totals.tokens, durationMs: Date.now() - ctx.startedAt },
  });
  const path = join(ctx.dir, 'evidence.md');
  writeFileSync(path, text);
  return path;
}

function gateEvent(ctx, attempt, gate, head, model) {
  return {
    type: 'gate-result', runId: ctx.run.runId, attempt, pass: gate.pass, failures: gate.failures,
    reviewableLines: gate.reviewableLines, budget: gate.budget, tamper: gate.tamper, model, head,
  };
}

/** What stops the loop after a failed attempt, or null when a retry may go ahead. */
function stopAfterFailure({ ctx, attempt, gate, tree, previous, sessionId, costUsd }) {
  const signature = signatureOf(gate.failures);
  if (previous && previous.tree === tree && previous.signature === signature) {
    return { result: 'no-progress', reason: 'the retry changed nothing and failed the same way' };
  }
  if (attempt >= 1 + ctx.config.retries) return { result: 'retries-exhausted', reason: gate.failures.map((f) => f.reason).join(',') };
  if (!sessionId) return { result: 'no-session', reason: 'the session reported no id to resume' };
  const usdLeft = ctx.ceilings.usd - (costUsd ?? 0);
  const msLeft = ctx.ceilingMs - (Date.now() - ctx.startedAt);
  if (usdLeft <= 0 || msLeft <= 0) return { result: 'budget-exhausted', reason: 'no dollars or time left for a retry' };
  return null;
}

/** Drive the attempts. Returns the `run-end` fields; throws only on unexpected errors. */
async function attemptsLoop(ctx, { gateConfig, env }) {
  const attempts = [];
  const commands = checkCommands(ctx);
  const maxAttempts = 1 + ctx.config.retries;
  let prompt = ctx.sessionPrompt;
  let resumeId = null;
  let usd = ctx.ceilings.usd;
  let ceilingMs = ctx.ceilingMs;
  let previous = null;
  let lastCommit = null;
  let last;
  for (let attempt = 1; ; attempt++) {
    const session = await invokeSession(ctx, { attempt, prompt, resumeId, usd, ceilingMs, env });
    last = session.event;
    if (last.outcome !== 'completed') {
      attempts.push({ attempt, outcome: last.outcome, pass: false, reviewableLines: null, failures: [], model: last.model ?? null });
      return { last, attempts, lastCommit, result: last.outcome, reason: last.reason ?? last.message };
    }
    const { head, committed } = commitWorkspace(ctx.work, attempt);
    if (committed) lastCommit = head;
    const gate = judge(ctx, head, gateConfig);
    appendEvent(ctx.repo, ctx.run.spec, gateEvent(ctx, attempt, gate, head, last.model));
    attempts.push({
      attempt, outcome: 'completed', pass: gate.pass, reviewableLines: gate.reviewableLines, failures: gate.failures.map((f) => f.reason),
      model: last.model ?? null,
    });
    if (gate.pass) {
      const evidence = writeEvidence(ctx, { gate, attempts, summary: session.summary });
      return { last, attempts, lastCommit, result: 'delivered', reason: null, evidence };
    }
    const tree = git(ctx.work, ['rev-parse', `${head}^{tree}`]).trim();
    const stop = stopAfterFailure({ ctx, attempt, gate, tree, previous, sessionId: last.sessionId, costUsd: session.summary.costUsd });
    if (stop) return { last, attempts, lastCommit, ...stop };
    previous = { tree, signature: signatureOf(gate.failures) };
    prompt = buildRetryMessage({ attempt, max: maxAttempts, gate, commands });
    resumeId = last.sessionId;
    usd = Number((ctx.ceilings.usd - session.summary.costUsd).toFixed(USD_DECIMALS));
    ceilingMs = ctx.ceilingMs - (Date.now() - ctx.startedAt);
  }
}

/**
 * Run a started run to a result.
 * @param {{repo: string, spec: string, promptFile: string, run?: string, config?: string, gateConfig?: string,
 *   env?: object, ceilingMsOverride?: number}} opts   `ceilingMsOverride` is for tests only
 * @returns {Promise<{ok: true, event: object} | {ok: false, reason: string, detail: string}>}
 */
export async function runLoop(opts) {
  const prep = prepareRun(opts);
  if (!prep.ok) return prep;
  if (prep.ended) return { ok: true, event: prep.ended };
  const { ctx } = prep;
  let outcome;
  try {
    outcome = await attemptsLoop(ctx, { gateConfig: opts.gateConfig, env: opts.env });
  } catch (e) {
    appendEvent(ctx.repo, ctx.run.spec, { type: 'run-end', runId: ctx.run.runId, result: 'error', reason: e.message, attempts: 0, head: null });
    throw e;
  }
  const event = appendEvent(ctx.repo, ctx.run.spec, {
    type: 'run-end', runId: ctx.run.runId, result: outcome.result, reason: outcome.reason, attempts: outcome.attempts.length, head: outcome.lastCommit,
  });
  writeReport(ctx, outcome.last, {
    result: outcome.result, attempts: outcome.attempts, ...(outcome.evidence ? { evidence: outcome.evidence } : {}),
  });
  return { ok: true, event };
}
