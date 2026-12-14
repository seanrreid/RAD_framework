// Fixtures for the M5b land tests: a repository on `main` with a local bare `origin`, and delivered runs built
// directly (a run-start, a workspace clone with a committed head, evidence.md, a delivered run-end).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runRepo, SPEC } from './runrepo.js';
import { makeTmp } from './gitrepo.js';
import { specText } from './spec.js';
import { writeRunConfig } from './launchrepo.js';
import { appendEvent, logPath } from '../../src/events.js';
import { runDir } from '../../src/launch.js';

export const OTHER_SPEC = 'other.md';
export const TITLE = 'Land fixture title';
export const EVIDENCE = [
  '# Delivery evidence for run', '', '## Intent', '', 'Change app.js.', '', '---', '', '```', 'code # not a comment', '```',
  '# a line starting with a hash', 'trailing spaces   ', '', '## Findings', '', 'none', '',
].join('\n');

const CLEAN = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
export const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: CLEAN }).trim();

const titled = (opts) => `# ${TITLE}\n${specText({ checks: ['node frozen/red.js'], ...opts })}`;

/** Default changes a run makes to the snapshot. */
export const CHANGES = { 'src/app.js': 'changed by the run\n', 'src/new.js': 'new file\n' };

/** Write a file (mode optional) and make its directory. */
export function put(path, content, mode) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mode) chmodSync(path, mode);
}

/**
 * A repo on `main` with a committed titled spec (SPEC) and a second one (OTHER_SPEC), a bare `origin` holding the
 * same commit, a runner config whose `runsRoot` is private, and helpers to deliver runs and read state.
 */
export function landRepo({ untitled = false } = {}) {
  const text = untitled ? specText({ checks: ['node frozen/red.js'] }) : titled();
  const r = runRepo({ text, files: { [OTHER_SPEC]: titled() } });
  const dir = r.repo.dir;
  r.repo.git('branch', '-M', 'main');
  const originDir = makeTmp('rad-m5b-origin-');
  sh(originDir, 'init', '-q', '--bare', '-b', 'main');
  r.repo.git('remote', 'add', 'origin', originDir);
  r.repo.git('push', '-q', 'origin', 'main');
  const runsRoot = makeTmp('rad-m5b-runs-');
  const configPath = writeRunConfig(process.execPath, { runsRoot });
  const snapshot = r.repo.git('rev-parse', 'HEAD');
  let counter = 0;

  /** Deliver a run: run-start at the current HEAD, a workspace with `changes` committed, evidence, run-end. */
  const deliver = ({ spec = SPEC, changes = CHANGES, evidence = EVIDENCE, runSnapshot = snapshot } = {}) => {
    const runId = `run-land${++counter}`;
    appendEvent(dir, spec, { type: 'run-start', runId, spec, snapshot: runSnapshot, fingerprint: 'f', size: 'normal' });
    const base = runDir(dir, runId, runsRoot);
    const work = join(base, 'work');
    mkdirSync(base, { recursive: true });
    sh(base, 'clone', '-q', '--no-checkout', '--', dir, work);
    sh(work, 'checkout', '-q', '-b', `rad/${runId}`, runSnapshot);
    sh(work, 'remote', 'remove', 'origin');
    for (const [path, content] of Object.entries(changes)) put(join(work, path), content);
    sh(work, 'add', '-A');
    execFileSync('git', ['-c', 'user.name=rad', '-c', 'user.email=rad@localhost', 'commit', '-q', '--allow-empty', '-m', 'attempt 1'], { cwd: work, env: CLEAN });
    const head = sh(work, 'rev-parse', 'HEAD');
    if (evidence !== null) writeFileSync(join(base, 'evidence.md'), evidence);
    appendEvent(dir, spec, { type: 'run-end', runId, result: 'delivered', reason: null, attempts: 1, head });
    return { runId, spec, base, work, head, evidencePath: join(base, 'evidence.md') };
  };

  const land = (run, { extra = [], env = {}, config = configPath, spec = run.spec } = {}) =>
    r.run(['land', '--spec', spec, '--run', run.runId, '--config', config, ...extra], { env });

  /** Commit `files` on local main and push them to origin. */
  const advanceMain = (files, { push = true } = {}) => {
    for (const [path, content] of Object.entries(files)) put(join(dir, path), content);
    const sha = r.repo.commit('main moves on');
    if (push) r.repo.git('push', '-q', 'origin', 'main');
    return sha;
  };

  /** Everything a refusal must leave alone. */
  const snap = () => ({
    refs: r.repo.git('for-each-ref'),
    head: r.repo.git('rev-parse', 'HEAD'),
    status: r.repo.git('status', '--porcelain'),
    origin: sh(originDir, 'for-each-ref'),
    log: ['', ...[SPEC, OTHER_SPEC]].map((s) => (s && existsSync(logPath(dir, s)) ? readFileSync(logPath(dir, s), 'utf8') : '')),
  });
  const cleanup = () => {
    r.cleanup();
    rmSync(originDir, { recursive: true, force: true });
    rmSync(runsRoot, { recursive: true, force: true });
  };
  return { ...r, dir, originDir, runsRoot, configPath, snapshot, deliver, land, advanceMain, snap, cleanup, git: r.repo.git };
}

/** The parsed commit: header lines and the message exactly as stored. */
export function commitOf(repoDir, ref) {
  const raw = execFileSync('git', ['cat-file', 'commit', ref], { cwd: repoDir, encoding: 'utf8', env: CLEAN });
  const split = raw.indexOf('\n\n');
  const headers = raw.slice(0, split).split('\n');
  return { parents: headers.filter((h) => h.startsWith('parent ')).length, message: raw.slice(split + 2), headers };
}

/** A hook file that appends to `marker` when run. */
export function markerHook(hooksDir, name, marker) {
  put(join(hooksDir, name), `#!/bin/sh\necho ${name} >> '${marker}'\nexit 0\n`, 0o755);
}
