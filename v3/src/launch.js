// `rad-run launch` (M4a R4-R14): one isolated headless session for a started run, watched to its end.
// The launcher never judges the work (that is the gate's job) and never touches the source repository.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { parseSpec } from './spec.js';
import { appendEvent, readEvents } from './events.js';
import { loadRunConfig, DEFAULT_RUN_CONFIG_PATH } from './run-config.js';
import { resolveCeilings } from './ceilings.js';
import { buildSessionArgs, sessionEnv, summarizeStream, createStreamTracker, classify } from './session.js';
import { loadRuntimePrompt, loadBannedPhrases, checkRuntimePrompt, renderRuntimePrompt, composePrompt } from './prompt.js';
import { readSetup, runSetup } from './setup.js';
import { scrubbedEnv, makeThrowawayHome } from './exec.js';
import { decisionLogPath, decisionLogBytes } from './decision-log.js';

const ADAPTER = 'claude';
const KILL_GRACE_MS = 1500;
const BLOCKED_POLL_MS = 200;
const METER_FILE = 'meter.json';
const BLOCKED_FILE = 'blocked.json';
const RAD_BIN = fileURLToPath(new URL('../bin/rad', import.meta.url));

const SLUG_HASH_LENGTH = 12;

/**
 * The run's private directory: workspace, raw stream, gh config. It lives under `runsRoot`, never inside
 * `.git`: Claude Code refuses file edits there. The repository is named by its folder plus a hash of its
 * real git directory, so two clones with the same name do not collide.
 */
export function runDir(repo, runId, runsRoot) {
  const common = realpathSync(resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()));
  const top = git(repo, ['rev-parse', '--show-toplevel']).trim();
  const hash = createHash('sha256').update(common).digest('hex').slice(0, SLUG_HASH_LENGTH);
  return join(runsRoot, `${basename(top)}-${hash}`, runId);
}

function readPrompt(path) {
  const text = readFileSync(path, 'utf8');
  if (text.trim() === '') throw new Error(`prompt file ${path} is empty`);
  return text;
}

function findRun(events, runId) {
  const starts = events.filter((e) => e.type === 'run-start');
  return runId ? starts.find((e) => e.runId === runId) ?? null : starts.at(-1) ?? null;
}

/** Clone at the snapshot onto rad/<runId>, with no remote, so nothing in it can reach the source repo. */
function createWorkspace(repo, dir, run) {
  const work = join(dir, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  git(dir, ['clone', '-q', '--no-checkout', '--', resolve(repo), work]);
  git(work, ['checkout', '-q', '-b', `rad/${run.runId}`, run.snapshot]);
  git(work, ['remote', 'remove', 'origin']);
  return work;
}

function ceilingsFor(repo, run, config) {
  const parse = parseSpec(git(repo, ['show', `${run.snapshot}:${run.spec}`]));
  return resolveCeilings(parse, config);
}

/** Kill the whole process group; the group leader is the session, so its children go with it. */
function killGroup(pid, signal, onEperm = () => {}) {
  try {
    process.kill(-pid, signal);
  } catch (e) {
    if (e.code === 'EPERM') onEperm(`rad: could not send ${signal} to the session's process group: ${e.code}`);
    else if (e.code !== 'ESRCH') throw e;
  }
}

/** Write a JSON file in one step, so a reader never sees half of it. */
function writeJsonAtomic(path, value) {
  writeFileSync(`${path}.tmp`, JSON.stringify(value));
  renameSync(`${path}.tmp`, path);
}

/** The reason in blocked.json, or null when the session has not asked to stop. */
function readBlocked(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')).reason || 'no reason given';
  } catch {
    return 'blocked (the reason could not be read)';
  }
}

/**
 * Run the session to its end, to the wall-clock ceiling, or to a blocked exit, reading its output line by
 * line as it arrives through `onLine`. Resolves with what was observed.
 */
export function watch({ command, args, cwd, env, ceilingMs, blockedFile, onLine }) {
  return new Promise((resolveWatch) => {
    const started = Date.now();
    const out = [];
    const err = [];
    let carry = '';
    let timedOut = false;
    let blocked = null;
    let done = false;
    const notes = [];
    const note = (line) => notes.push(line);
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let killTimer;
    const stop = () => {
      killGroup(child.pid, 'SIGTERM', note);
      killTimer ??= setTimeout(() => finish(null), KILL_GRACE_MS);
    };
    const finish = (exitCode, message) => {
      if (done) return;
      done = true;
      clearTimeout(ceilingTimer);
      clearTimeout(killTimer);
      clearInterval(blockedPoll);
      killGroup(child.pid, 'SIGKILL', note);
      if (carry !== '') onLine(carry);
      let stderr = err.join('');
      if (notes.length > 0) stderr += `${stderr === '' || stderr.endsWith('\n') ? '' : '\n'}${notes.join('\n')}\n`;
      resolveWatch({ stdout: out.join(''), stderr, exitCode, timedOut, blocked, durationMs: Date.now() - started, message });
    };
    const ceilingTimer = setTimeout(() => {
      timedOut = true;
      stop();
    }, ceilingMs);
    const blockedPoll = setInterval(() => {
      blocked ??= readBlocked(blockedFile);
      if (blocked !== null) stop();
    }, BLOCKED_POLL_MS);
    child.stdout.on('data', (d) => {
      const text = d.toString();
      out.push(text);
      const lines = (carry + text).split('\n');
      carry = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', (d) => err.push(d.toString()));
    child.on('error', (e) => finish(null, `could not start the session: ${e.message}`));
    child.on('close', (code) => finish(code));
  });
}

function endEvent(runId, attempt, watched, summary, verdict) {
  return {
    type: 'session-end', runId, attempt, sessionId: summary.sessionId, outcome: verdict.outcome, model: summary.model,
    turns: summary.turns, tokens: summary.tokens, costUsd: summary.costUsd, durationMs: watched.durationMs,
    exitCode: watched.exitCode, subtype: summary.subtype, message: watched.message ?? verdict.message,
    ...(watched.blocked ? { reason: watched.blocked } : {}),
  };
}

const ZERO_TOKENS = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
const addTokens = (a, b) => Object.fromEntries(Object.keys(ZERO_TOKENS).map((k) => [k, a[k] + b[k]]));

/** Run the snapshot's check setup in the workspace, scrubbed env and throwaway HOME. Null when it passes or is absent. */
function runWorkspaceSetup(repo, run, work) {
  const setup = readSetup(repo, run.snapshot);
  if (setup.ok && setup.commands.length === 0) return null;
  const home = makeThrowawayHome();
  try {
    return runSetup(setup, { cwd: work, env: scrubbedEnv({ home: home.dir }) });
  } finally {
    home.cleanup();
  }
}

/**
 * Everything a run needs before its first session: config, task, the run's `run-start`, ceilings, the isolated
 * workspace, the first meter file and the `session-start` event. Returns a refusal or `{ ok: true, ctx }`.
 * @throws before any event is written when the config, prompt, log or workspace is unusable
 */
export function prepareRun({ repo, spec, promptFile, run: runId, config: configPath = DEFAULT_RUN_CONFIG_PATH, ceilingMsOverride }) {
  const config = loadRunConfig(configPath);
  const task = readPrompt(promptFile);
  const events = readEvents(repo, spec);
  const run = findRun(events, runId);
  if (!run) return { ok: false, reason: 'no-run', detail: runId ? `no run-start for ${runId}` : `no run-start for ${spec}` };
  if (events.some((e) => e.type === 'session-start' && e.runId === run.runId)) {
    return { ok: false, reason: 'already-launched', detail: `${run.runId} already has a session` };
  }
  const ceilings = ceilingsFor(repo, run, config);
  const dir = runDir(repo, run.runId, config.runsRoot);
  const work = join(dir, 'work');
  const sessionPrompt = buildSessionPrompt({ dir, work, spec: run.spec, task });
  createWorkspace(repo, dir, run);
  const bad = runWorkspaceSetup(repo, run, work);
  if (bad) {
    const event = appendEvent(repo, run.spec, {
      type: 'run-end', runId: run.runId, result: 'setup-failed', reason: bad.detail, attempts: 0, head: null,
    });
    return { ok: true, ended: event };
  }
  const ghConfigDir = join(dir, 'gh-empty');
  mkdirSync(ghConfigDir, { recursive: true });
  const ctx = {
    repo, config, run, ceilings, dir, work, ghConfigDir, sessionPrompt, startedAt: Date.now(),
    ceilingMs: ceilingMsOverride ?? ceilings.minutes * 60_000,
    meterFile: join(dir, METER_FILE), blockedFile: join(dir, BLOCKED_FILE),
    totals: { turns: 0, tokens: { ...ZERO_TOKENS } },
  };
  writeJsonAtomic(ctx.meterFile, { startedAt: ctx.startedAt, ceilingMs: ctx.ceilingMs, turns: 0, tokens: ZERO_TOKENS });
  appendEvent(repo, run.spec, {
    type: 'session-start', runId: run.runId, adapter: ADAPTER, model: config.model, ceilings,
    enforcement: config.timeOnly ? 'time-only' : 'native',
  });
  return { ok: true, ctx };
}

/**
 * Run one session invocation (the first, or a resume of `resumeId`) for a prepared run, and record how it ended.
 * `usd` and `ceilingMs` are what this invocation may use; the meter keeps showing the whole run.
 * @returns {Promise<{event: object, summary: object, watched: object}>}
 */
export async function invokeSession(ctx, { attempt, prompt, resumeId = null, usd, ceilingMs, env = process.env }) {
  const { repo, run, config, dir } = ctx;
  const tracker = createStreamTracker();
  rmSync(ctx.blockedFile, { force: true });
  const writeMeter = () => {
    const s = tracker.summary();
    writeJsonAtomic(ctx.meterFile, {
      startedAt: ctx.startedAt, ceilingMs: ctx.ceilingMs, turns: ctx.totals.turns + s.turns, tokens: addTokens(ctx.totals.tokens, s.tokens),
    });
  };
  const watched = await watch({
    command: config.claudePath, cwd: ctx.work, env: sessionEnv(env, ctx.ghConfigDir, { RAD_RUN_DIR: dir }),
    args: buildSessionArgs({ model: config.model, prompt, usd, timeOnly: config.timeOnly, resumeId }),
    ceilingMs, blockedFile: ctx.blockedFile,
    onLine: (line) => {
      const before = tracker.summary().turns;
      tracker.push(line);
      if (tracker.summary().turns !== before) writeMeter();
    },
  });
  const suffix = attempt === 1 ? '' : `-${attempt}`;
  writeFileSync(join(dir, `stream${suffix}.jsonl`), watched.stdout);
  writeFileSync(join(dir, `stderr${suffix}.txt`), watched.stderr);
  const summary = summarizeStream(watched.stdout.split('\n'));
  const verdict = classify({ summary, exitCode: watched.exitCode, timedOut: watched.timedOut, model: config.model, blocked: watched.blocked });
  if (watched.blocked) appendEvent(repo, run.spec, { type: 'blocked', runId: run.runId, reason: watched.blocked });
  const event = appendEvent(repo, run.spec, endEvent(run.runId, attempt, watched, summary, verdict));
  ctx.totals = { turns: ctx.totals.turns + summary.turns, tokens: addTokens(ctx.totals.tokens, summary.tokens) };
  return { event, summary, watched };
}

/**
 * Launch one session for a started run: no gate, no retry (M4a).
 * @param {{repo: string, spec: string, promptFile: string, run?: string, config?: string,
 *   env?: object, ceilingMsOverride?: number}} opts   `ceilingMsOverride` is for tests only
 * @returns {Promise<{ok: true, event: object} | {ok: false, reason: string, detail: string}>}
 */
export async function launch(opts) {
  const prep = prepareRun(opts);
  if (!prep.ok) return prep;
  if (prep.ended) return { ok: true, event: prep.ended };
  const { ctx } = prep;
  const { event } = await invokeSession(ctx, {
    attempt: 1, prompt: ctx.sessionPrompt, usd: ctx.ceilings.usd, ceilingMs: ctx.ceilingMs, env: opts.env,
  });
  writeReport(ctx, event);
  return { ok: true, event };
}

/** The runtime prompt, rendered and checked (fail closed), then the task text. */
function buildSessionPrompt({ dir, work, spec, task }) {
  const template = loadRuntimePrompt();
  const problems = checkRuntimePrompt(template, loadBannedPhrases());
  if (problems.length > 0) throw new Error(`runtime prompt: ${problems.map((p) => p.kind).join(', ')}`);
  const runtime = renderRuntimePrompt(template, { spec: join(work, spec), decisionLog: decisionLogPath(dir), rad: RAD_BIN });
  return composePrompt(runtime, task);
}

/** report.json (M4b R8): what a human or the next step needs to find after any session; `extra` adds fields. */
export function writeReport(ctx, event, extra = {}) {
  const log = decisionLogPath(ctx.dir);
  writeFileSync(join(ctx.dir, 'report.json'), JSON.stringify({
    runId: ctx.run.runId, outcome: event.outcome, message: event.message, reason: event.reason ?? null, costUsd: event.costUsd,
    tokens: event.tokens, durationMs: event.durationMs, branch: `rad/${ctx.run.runId}`, workspace: ctx.work,
    decisionLog: { path: log, bytes: decisionLogBytes(log) }, ...extra,
  }, null, 2));
}
