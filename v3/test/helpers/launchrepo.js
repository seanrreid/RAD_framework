// Plumbing for the M4a/M4b tests: a fake `claude` executable, a runner config that points at it, and a repo
// with an approved, started run ready to launch. No test here talks to a real model.
import { writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRepo, SPEC } from './runrepo.js';
import { makeTmp } from './gitrepo.js';
import { runDir } from '../../src/launch.js';
import { loadRuntimePrompt, renderRuntimePrompt, composePrompt } from '../../src/prompt.js';

export const MODEL = 'test-model';
export const PROMPT = 'Make the checks pass. This is a test prompt.';
export const RAD_BIN = fileURLToPath(new URL('../../bin/rad', import.meta.url));

export const RUN_CONFIG = Object.freeze({
  model: MODEL,
  ceilings: Object.freeze({
    small: Object.freeze({ usd: 2, minutes: 10 }),
    normal: Object.freeze({ usd: 10, minutes: 90 }),
    hardCap: Object.freeze({ usd: 30, minutes: 180 }),
  }),
  timeOnly: false,
  runsRoot: '/tmp/rad-m4a-unused-runs-root',
  retries: 2,
  queueCap: 2,
});

export const SESSION_ID = 'sess-test-1';
export const init = (model = MODEL, session_id = SESSION_ID) => ({
  type: 'system', subtype: 'init', model, session_id, tools: ['Bash', 'Edit', 'Read', 'Write'],
});
export const assistant = (usage = {}, model = MODEL) => ({
  type: 'assistant',
  message: { model, content: [{ type: 'text', text: 'ok' }], usage: {
    input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...usage } },
});
export const result = (o = {}) => ({
  type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.0123, num_turns: 2, result: 'done', ...o,
});
export const GOOD_STREAM = [init(), assistant({ input_tokens: 2, output_tokens: 16, cache_creation_input_tokens: 100 }),
  assistant({ input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 50 }), result()];

// The fake session. A scenario is either the simple M4a shape (lines, exit, sleepMs, child, checkLog) or a
// list of `steps` run in order: { print: [events] } { sleep: ms } { rad: [args] } { log: text } { write: {path: text} }
// { waitForChild: true } { exit: code }. `invocations: [scenario, ...]` picks one scenario per call (the last repeats), for retries.
const FAKE_SOURCE = (execPath) => `#!${execPath}
const fs = require('fs'), path = require('path'), cp = require('child_process');
const dir = __dirname;
const callsPath = path.join(dir, 'calls.log');
const idx = fs.existsSync(callsPath) ? fs.readFileSync(callsPath, 'utf8').split('\\n').filter(Boolean).length : 0;
const all = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
const sc = all.invocations ? { radBin: all.radBin, ...all.invocations[Math.min(idx, all.invocations.length - 1)] } : all;
const recordPath = path.join(dir, 'record.json');
const record = { argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), radCalls: [] };
const meterFile = process.env.RAD_RUN_DIR && path.join(process.env.RAD_RUN_DIR, 'meter.json');
if (meterFile && fs.existsSync(meterFile)) record.meterAtStart = fs.readFileSync(meterFile, 'utf8');
if (sc.checkLog && fs.existsSync(sc.checkLog)) record.logAtStart = fs.readFileSync(sc.checkLog, 'utf8');
const save = () => {
  fs.writeFileSync(recordPath, JSON.stringify(record));
  fs.writeFileSync(path.join(dir, 'record-' + idx + '.json'), JSON.stringify(record));
};
save();
fs.appendFileSync(callsPath, 'call\\n');
const out = (l) => process.stdout.write((typeof l === 'string' ? l : JSON.stringify(l)) + '\\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function startChild() {
  cp.spawn(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)',
    path.join(dir, 'child.pid')], { stdio: 'ignore' });
}
async function runSteps() {
  for (const st of sc.steps) {
    for (const l of st.print || []) out(l);
    if (st.sleep) await wait(st.sleep);
    if (st.waitForChild) {
      const pidFile = path.join(dir, 'child.pid');
      for (let i = 0; i < 250 && !fs.existsSync(pidFile); i++) await wait(20);
    }
    if (st.rad) {
      const r = cp.spawnSync(process.execPath, [sc.radBin, ...st.rad], { env: process.env, encoding: 'utf8' });
      record.radCalls.push({ args: st.rad, status: r.status, stdout: r.stdout, stderr: r.stderr });
      save();
    }
    if (st.log !== undefined) fs.writeFileSync(path.join(process.env.RAD_RUN_DIR, 'decision-log.md'), st.log);
    for (const [rel, text] of Object.entries(st.write || {})) {
      fs.mkdirSync(path.dirname(path.resolve(rel)), { recursive: true });
      fs.writeFileSync(path.resolve(rel), text);
    }
    if (st.exit !== undefined) process.exit(st.exit);
  }
  process.exit(0);
}
function run() {
  if (sc.child) startChild();
  if (sc.steps) { runSteps(); return; }
  for (const l of sc.lines || []) out(l);
  if (sc.sleepMs) setTimeout(() => process.exit(sc.exit || 0), sc.sleepMs);
  else process.exit(sc.exit == null ? 0 : sc.exit);
}
// The launcher must close stdin: wait for EOF, and fail loudly if it never comes.
const guard = setTimeout(() => process.exit(99), 3000);
process.stdin.on('data', () => {});
process.stdin.on('end', () => { clearTimeout(guard); run(); });
`;

/** Make a fake claude in its own directory. Returns paths and readers for what it saw. */
export function makeFakeClaude(scenario = {}) {
  const dir = makeTmp('rad-m4a-fake-');
  const path = join(dir, 'claude');
  writeFileSync(path, FAKE_SOURCE(process.execPath));
  chmodSync(path, 0o755);
  const api = {
    dir, path,
    setScenario(next) { writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ radBin: RAD_BIN, ...next })); },
    record: () => JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8')),
    recordAt: (i) => JSON.parse(readFileSync(join(dir, `record-${i}.json`), 'utf8')),
    calls: () => (existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean).length : 0),
    childPid: () => (existsSync(join(dir, 'child.pid')) ? Number(readFileSync(join(dir, 'child.pid'), 'utf8')) : null),
  };
  api.setScenario(scenario);
  return api;
}

/** Write a runner config file; `overrides` replace top-level keys, `claudePath` defaults to the fake. */
export function writeRunConfig(claudePath, overrides = {}) {
  const dir = makeTmp('rad-m4a-config-');
  const path = join(dir, 'run.config.json');
  writeFileSync(path, JSON.stringify({ claudePath, ...RUN_CONFIG, ...overrides }, null, 2));
  return path;
}

/**
 * A repo with a committed spec, an approval and a run-start, plus a fake claude, config and prompt file.
 * @param {object} [o]
 * @param {object} [o.scenario]   what the fake does
 * @param {object} [o.config]     config overrides
 * @param {object} [o.runRepoOpts]
 * @param {boolean} [o.started]   false leaves the run un-started
 */
export function launchRepo({ scenario = { lines: GOOD_STREAM }, config = {}, runRepoOpts = {}, started = true } = {}) {
  const r = runRepo(runRepoOpts);
  const fake = makeFakeClaude(scenario);
  const runsRoot = makeTmp('rad-m4a-runs-');
  const configPath = writeRunConfig(fake.path, { runsRoot, ...config });
  const promptFile = join(makeTmp('rad-m4a-prompt-'), 'prompt.txt');
  writeFileSync(promptFile, PROMPT);
  let runStart = null;
  if (started) {
    if (r.approve().status !== 0) throw new Error('fixture: approve failed');
    const s = r.start();
    if (s.status !== 0) throw new Error(`fixture: start failed: ${s.stdout}`);
    runStart = s.json;
  }
  const args = (extra = []) => ['launch', '--spec', SPEC, '--prompt-file', promptFile, '--config', configPath, ...extra];
  const launch = (extra = [], opts = {}) => r.run(args(extra), opts);
  const loop = (extra = [], opts = {}) => r.run(['run', ...args(extra).slice(1)], opts);
  const cleanup = () => {
    r.cleanup();
    rmSync(fake.dir, { recursive: true, force: true });
    rmSync(runsRoot, { recursive: true, force: true });
  };
  const self = { ...r, cleanup, fake, runsRoot, configPath, promptFile, runStart, runId: runStart?.runId, args, launch, loop };
  self.dir = () => runDir(r.repo.dir, self.runId, runsRoot);
  return self;
}

/** The prompt argument the launcher must give the session for this run: runtime prompt, blank line, task. */
export function expectedPrompt(L, task = PROMPT) {
  const dir = L.dir();
  const runtime = renderRuntimePrompt(loadRuntimePrompt(), {
    spec: join(dir, 'work', SPEC), decisionLog: join(dir, 'decision-log.md'), rad: RAD_BIN,
  });
  return composePrompt(runtime, task);
}

export { SPEC };
