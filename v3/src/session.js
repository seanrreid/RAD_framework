// The headless session, as pure functions (M4a R6, R7, R9, R10, R14). Flags and stream shapes are those
// observed in the M4 spike on claude 2.1.346 (PRD Q11): `--restricted` plus `--tools` give exactly the
// R10 tool set, `--allowedTools` only grants permission to use them, and dollars appear only in `result`.

export const SESSION_TOOLS = 'Bash,Read,Edit,Write';
const ENV_ALLOW_LIST = ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM'];

/**
 * Arguments after the executable. `--max-budget-usd` is left out when only wall-clock is enforced. With a
 * `resumeId` the session continues that one (M4c-1 R2); persistence is on so there is something to resume.
 */
export function buildSessionArgs({ model, prompt, usd, timeOnly, resumeId, tools = SESSION_TOOLS }) {
  return [
    '-p', prompt, ...(resumeId ? ['--resume', resumeId] : []), '--model', model, '--output-format', 'stream-json', '--verbose', '--restricted',
    '--tools', tools, '--allowedTools', tools, '--strict-mcp-config', '--disable-slash-commands',
    ...(timeOnly ? [] : ['--max-budget-usd', String(usd)]),
  ];
}

/**
 * The session's whole environment: allow-listed variables plus fixed neutralisers for git, ssh and gh,
 * plus whatever the launcher adds in `extra` (M4b adds RAD_RUN_DIR).
 */
export function sessionEnv(source, ghConfigDir, extra = {}) {
  const env = {};
  for (const key of ENV_ALLOW_LIST) if (typeof source?.[key] === 'string') env[key] = source[key];
  return {
    ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 'false', GH_CONFIG_DIR: ghConfigDir,
    ...extra,
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function addUsage(tokens, usage) {
  tokens.input += num(usage?.input_tokens);
  tokens.output += num(usage?.output_tokens);
  tokens.cacheCreation += num(usage?.cache_creation_input_tokens);
  tokens.cacheRead += num(usage?.cache_read_input_tokens);
}

function parseLine(line) {
  try {
    const event = JSON.parse(line);
    return event !== null && typeof event === 'object' && !Array.isArray(event) ? event : null;
  } catch {
    return null;
  }
}

/** Read stream-json lines one at a time; `summary()` is current after every `push`. Non-objects are skipped. */
export function createStreamTracker() {
  const s = {
    model: null, sessionId: null, turns: 0, tokens: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
    costUsd: null, subtype: null, isError: false, resultText: '', hasResult: false,
  };
  return {
    push(line) {
      const e = parseLine(line);
      if (!e) return;
      if (e.type === 'system' && e.subtype === 'init' && s.model === null) {
        s.model = typeof e.model === 'string' ? e.model : null;
        s.sessionId = typeof e.session_id === 'string' ? e.session_id : null;
      }
      else if (e.type === 'assistant') {
        s.turns += 1;
        addUsage(s.tokens, e.message?.usage);
      } else if (e.type === 'result') {
        s.hasResult = true;
        s.costUsd = typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null;
        s.subtype = typeof e.subtype === 'string' ? e.subtype : null;
        s.isError = e.is_error === true;
        s.resultText = typeof e.result === 'string' ? e.result : '';
      }
    },
    summary: () => ({ ...s, tokens: { ...s.tokens } }),
  };
}

/** Read a whole stream into a summary. */
export function summarizeStream(lines) {
  const tracker = createStreamTracker();
  for (const line of lines) tracker.push(line);
  return tracker.summary();
}

const verdict = (outcome, message) => ({ outcome, message });

/** Exactly one outcome per session (M4a R10). `completed` means the session ended, not that the work is good. */
export function classify({ summary, exitCode, timedOut, model, blocked = null }) {
  if (blocked) return verdict('blocked', `blocked by the session: ${blocked}`);
  if (timedOut) return verdict('timeout', 'wall-clock ceiling reached; the session was killed');
  if (!summary.hasResult) return verdict('no-result', `the session ended without a result (exit ${exitCode})`);
  if (summary.subtype === 'error_max_budget_usd') return verdict('over-budget', 'the dollar ceiling was reached');
  if (summary.model !== model) {
    return verdict('session-error', `the session reported model ${JSON.stringify(summary.model)}, expected ${JSON.stringify(model)}`);
  }
  if (summary.isError) return verdict('session-error', summary.resultText || `the session reported an error (${summary.subtype})`);
  if (exitCode !== 0) return verdict('session-error', `the session exited with code ${exitCode} after a success result`);
  return verdict('completed', 'the session ended normally');
}
