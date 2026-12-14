// M4a session building and reading: pure functions (M4a R6, R7, R9, R10, R14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { init, assistant, result, GOOD_STREAM, MODEL } from './helpers/launchrepo.js';
import { buildSessionArgs, sessionEnv, summarizeStream, classify } from '../src/session.js';

const TOOLS = 'Bash,Read,Edit,Write';
const lines = (events) => events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));

// ---- R6 / R14: command line ----

test('[R6][E11] the command line is exactly the specified flags, in order', () => {
  assert.deepEqual(buildSessionArgs({ model: 'm-1', prompt: 'do the thing', usd: 2.5, timeOnly: false }), [
    '-p', 'do the thing', '--model', 'm-1', '--output-format', 'stream-json', '--verbose', '--restricted',
    '--tools', TOOLS, '--allowedTools', TOOLS, '--strict-mcp-config', '--disable-slash-commands',
    '--no-session-persistence', '--max-budget-usd', '2.5',
  ]);
});

test('[R6] the prompt is one argument, whatever it contains', () => {
  const prompt = 'line one\nline "two" $HOME `x` --flag';
  const args = buildSessionArgs({ model: 'm', prompt, usd: 1, timeOnly: false });
  assert.equal(args[0], '-p');
  assert.equal(args[1], prompt);
  assert.equal(args.filter((a) => a === prompt).length, 1);
});

test('[R14][E24] timeOnly omits the dollar ceiling flag and its value', () => {
  const args = buildSessionArgs({ model: 'm', prompt: 'p', usd: 5, timeOnly: true });
  assert.ok(!args.includes('--max-budget-usd'));
  assert.ok(!args.includes('5'));
  assert.equal(args.length, buildSessionArgs({ model: 'm', prompt: 'p', usd: 5, timeOnly: false }).length - 2);
});

// ---- R7: environment ----

test('[R7][E12] only the allow-listed variables and the fixed ones survive', () => {
  const source = {
    PATH: '/usr/bin', HOME: '/home/me', USER: 'me', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', LC_ALL: 'C', TERM: 'xterm',
    GH_TOKEN: 'secret', GITHUB_TOKEN: 'secret', SSH_AUTH_SOCK: '/sock', ANTHROPIC_API_KEY: 'secret',
    AWS_SECRET_ACCESS_KEY: 'secret', NODE_OPTIONS: '--inspect', CLAUDE_CODE_OAUTH_TOKEN: 'secret',
  };
  const before = JSON.stringify(source);
  const env = sessionEnv(source, '/run/gh-empty');
  assert.deepEqual(env, {
    PATH: '/usr/bin', HOME: '/home/me', USER: 'me', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', LC_ALL: 'C', TERM: 'xterm',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 'false', GH_CONFIG_DIR: '/run/gh-empty',
  });
  assert.equal(JSON.stringify(source), before, 'source must not be mutated');
});

test('[R7] variables absent from the caller stay absent; the fixed ones are always set', () => {
  const env = sessionEnv({ PATH: '/bin', HOME: '/h', USER: 'u' }, '/g');
  assert.deepEqual(Object.keys(env).sort(), ['GH_CONFIG_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'HOME', 'PATH', 'USER']);
});

// ---- R9: reading the stream ----

test('[R9][E14] tokens are summed across assistant messages; cost and subtype come from the result', () => {
  const s = summarizeStream(lines(GOOD_STREAM));
  assert.equal(s.model, MODEL);
  assert.equal(s.turns, 2);
  assert.deepEqual(s.tokens, { input: 5, output: 20, cacheCreation: 100, cacheRead: 50 });
  assert.equal(s.costUsd, 0.0123);
  assert.equal(s.subtype, 'success');
  assert.equal(s.isError, false);
  assert.equal(s.resultText, 'done');
  assert.equal(s.hasResult, true);
});

test('[R9][E15] lines that are not JSON objects are skipped', () => {
  const noisy = lines(['', 'not json at all', '[]', '"a string"', '7', 'null', ...GOOD_STREAM, '{broken']);
  assert.deepEqual(summarizeStream(noisy), summarizeStream(lines(GOOD_STREAM)));
});

test('[R9] a stream with no result event has no cost and hasResult false', () => {
  const s = summarizeStream(lines([init(), assistant({ output_tokens: 3 })]));
  assert.equal(s.hasResult, false);
  assert.equal(s.costUsd, null);
  assert.equal(s.turns, 1);
  assert.equal(s.model, MODEL);
});

test('[R9] an empty stream has no model, no turns and zero tokens', () => {
  const s = summarizeStream([]);
  assert.equal(s.model, null);
  assert.equal(s.turns, 0);
  assert.deepEqual(s.tokens, { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });
  assert.equal(s.hasResult, false);
});

// ---- R10: outcomes ----

const classifyStream = (events, extra = {}) =>
  classify({ summary: summarizeStream(lines(events)), exitCode: 0, timedOut: false, model: MODEL, ...extra });

test('[R10][E16] a successful result with exit 0 is completed', () => {
  assert.equal(classifyStream(GOOD_STREAM).outcome, 'completed');
});

test('[R10][E17] subtype error_max_budget_usd is over-budget, even with a non-zero exit', () => {
  const stream = [init(), assistant(), result({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.5 })];
  assert.equal(classifyStream(stream, { exitCode: 1 }).outcome, 'over-budget');
});

test('[R10][E18] an error result with subtype success (an auth failure) is session-error, with the text', () => {
  const stream = [init(), assistant(), result({ is_error: true, result: 'Not logged in' })];
  const c = classifyStream(stream, { exitCode: 1 });
  assert.equal(c.outcome, 'session-error');
  assert.match(c.message, /Not logged in/);
});

test('[R10] a success result with a non-zero exit code is session-error, not completed', () => {
  assert.equal(classifyStream(GOOD_STREAM, { exitCode: 1 }).outcome, 'session-error');
});

test('[R10][E19] no result event is no-result', () => {
  assert.equal(classifyStream([init(), assistant()], { exitCode: 3 }).outcome, 'no-result');
  assert.equal(classifyStream([], { exitCode: 0 }).outcome, 'no-result');
});

test('[R10][E20] an init model that differs from the configured one, or is missing, is session-error', () => {
  const other = [init('some-other-model'), assistant(), result()];
  assert.equal(classifyStream(other).outcome, 'session-error');
  const none = [{ type: 'system', subtype: 'init' }, assistant(), result()];
  assert.equal(classifyStream(none).outcome, 'session-error');
});

test('[R10][R11] timedOut wins over everything else', () => {
  assert.equal(classifyStream(GOOD_STREAM, { timedOut: true }).outcome, 'timeout');
  assert.equal(classifyStream([], { timedOut: true, exitCode: null }).outcome, 'timeout');
});

test('[R10] every classification carries a non-empty message', () => {
  for (const c of [classifyStream(GOOD_STREAM), classifyStream([], { exitCode: 2 }), classifyStream(GOOD_STREAM, { timedOut: true })]) {
    assert.equal(typeof c.message, 'string');
    assert.ok(c.message.length > 0);
  }
});
