// `rad-run launch` (M4a R4-R14): one isolated headless session for a started run, watched to its end.
// The launcher never judges the work (that is the gate's job) and never touches the source repository.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { git } from './git.js';
import { parseSpec } from './spec.js';
import { appendEvent, readEvents } from './events.js';
import { loadRunConfig, DEFAULT_RUN_CONFIG_PATH } from './run-config.js';
import { resolveCeilings } from './ceilings.js';
import { buildSessionArgs, sessionEnv, summarizeStream, classify } from './session.js';

const ADAPTER = 'claude';
const KILL_GRACE_MS = 1500;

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
function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (e) {
    if (e.code !== 'ESRCH') throw e;
  }
}

/** Run the session to its end or to the wall-clock ceiling. Resolves with what was observed. */
function watch({ command, args, cwd, env, ceilingMs }) {
  return new Promise((resolveWatch) => {
    const started = Date.now();
    const out = [];
    const err = [];
    let timedOut = false;
    let done = false;
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const finish = (exitCode, message) => {
      if (done) return;
      done = true;
      clearTimeout(ceilingTimer);
      clearTimeout(killTimer);
      killGroup(child.pid, 'SIGKILL');
      resolveWatch({ stdout: out.join(''), stderr: err.join(''), exitCode, timedOut, durationMs: Date.now() - started, message });
    };
    let killTimer;
    const ceilingTimer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, 'SIGTERM');
      killTimer = setTimeout(() => finish(null), KILL_GRACE_MS);
    }, ceilingMs);
    child.stdout.on('data', (d) => out.push(d.toString()));
    child.stderr.on('data', (d) => err.push(d.toString()));
    child.on('error', (e) => finish(null, `could not start the session: ${e.message}`));
    child.on('close', (code) => finish(code));
  });
}

function endEvent(runId, watched, summary, verdict) {
  return {
    type: 'session-end', runId, outcome: verdict.outcome, model: summary.model, turns: summary.turns,
    tokens: summary.tokens, costUsd: summary.costUsd, durationMs: watched.durationMs, exitCode: watched.exitCode,
    subtype: summary.subtype, message: watched.message ?? verdict.message,
  };
}

/**
 * Launch one session for a started run.
 * @param {{repo: string, spec: string, promptFile: string, run?: string, config?: string,
 *   env?: object, ceilingMsOverride?: number}} opts   `ceilingMsOverride` is for tests only
 * @returns {Promise<{ok: true, event: object} | {ok: false, reason: string, detail: string}>}
 * @throws before any event is written when the config, prompt, log or workspace is unusable
 */
export async function launch({ repo, spec, promptFile, run: runId, config: configPath = DEFAULT_RUN_CONFIG_PATH, env = process.env, ceilingMsOverride }) {
  const config = loadRunConfig(configPath);
  const prompt = readPrompt(promptFile);
  const events = readEvents(repo, spec);
  const run = findRun(events, runId);
  if (!run) return { ok: false, reason: 'no-run', detail: runId ? `no run-start for ${runId}` : `no run-start for ${spec}` };
  if (events.some((e) => e.type === 'session-start' && e.runId === run.runId)) {
    return { ok: false, reason: 'already-launched', detail: `${run.runId} already has a session` };
  }
  const ceilings = ceilingsFor(repo, run, config);
  const dir = runDir(repo, run.runId, config.runsRoot);
  const work = createWorkspace(repo, dir, run);
  const ghConfigDir = join(dir, 'gh-empty');
  mkdirSync(ghConfigDir, { recursive: true });
  appendEvent(repo, run.spec, {
    type: 'session-start', runId: run.runId, adapter: ADAPTER, model: config.model, ceilings,
    enforcement: config.timeOnly ? 'time-only' : 'native',
  });
  const watched = await watch({
    command: config.claudePath, cwd: work, env: sessionEnv(env, ghConfigDir),
    args: buildSessionArgs({ model: config.model, prompt, usd: ceilings.usd, timeOnly: config.timeOnly }),
    ceilingMs: ceilingMsOverride ?? ceilings.minutes * 60_000,
  });
  writeFileSync(join(dir, 'stream.jsonl'), watched.stdout);
  writeFileSync(join(dir, 'stderr.txt'), watched.stderr);
  const summary = summarizeStream(watched.stdout.split('\n'));
  const verdict = classify({ summary, exitCode: watched.exitCode, timedOut: watched.timedOut, model: config.model });
  return { ok: true, event: appendEvent(repo, run.spec, endEvent(run.runId, watched, summary, verdict)) };
}
