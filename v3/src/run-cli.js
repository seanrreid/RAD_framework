// rad-run CLI. One JSON object on stdout. Exit codes: 0 success, 1 refusal (with a `reason`) or a session that
// did not complete, 2 usage error, unreadable log or config, unknown ref, held lock or any unexpected error.
// An error never exits 0.

import { approve, start } from './run.js';
import { launch } from './launch.js';
import { runLoop } from './loop.js';

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_ERROR = 2;

const USAGE = [
  'usage: rad-run <approve|start> --spec <path> [--ref <ref>]',
  '       rad-run launch --spec <path> --prompt-file <file> [--run <id>] [--config <file>]',
  '       rad-run run --spec <path> --prompt-file <file> [--run <id>] [--config <file>] [--gate-config <file>]',
].join('\n');
const COMMANDS = { approve, start, launch, run: runLoop };
const FLAGS = {
  approve: { '--spec': 'spec', '--ref': 'ref' },
  start: { '--spec': 'spec', '--ref': 'ref' },
  launch: { '--spec': 'spec', '--prompt-file': 'promptFile', '--run': 'run', '--config': 'config' },
  run: { '--spec': 'spec', '--prompt-file': 'promptFile', '--run': 'run', '--config': 'config', '--gate-config': 'gateConfig' },
};

/** Parse argv into { command, opts } or { error }. Unknown flags and missing values are errors. */
export function parseArgs(argv) {
  const [command, ...rest] = Array.isArray(argv) ? argv : [];
  if (!Object.hasOwn(COMMANDS, command ?? '')) return { error: `unknown or missing command ${JSON.stringify(command ?? '')}` };
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const key = FLAGS[command][rest[i]];
    if (!key) return { error: `unexpected argument ${rest[i]}` };
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) return { error: `${rest[i - 1]} requires a value` };
    opts[key] = value;
  }
  if (typeof opts.spec !== 'string' || opts.spec.trim() === '') return { error: '--spec is required' };
  if ((command === 'launch' || command === 'run') && !opts.promptFile) return { error: '--prompt-file is required' };
  return { command, opts };
}

/** Exit code for a result: a refusal, a session that did not complete, or a run that was not delivered, is 1. */
function exitFor(result) {
  if (!result.ok) return EXIT_REFUSED;
  const { event } = result;
  if (event.type === 'run-end') return event.result === 'delivered' ? EXIT_OK : EXIT_REFUSED;
  return event.type === 'session-end' && event.outcome !== 'completed' ? EXIT_REFUSED : EXIT_OK;
}

/**
 * @param {string[]} argv  arguments after the program name
 * @param {{ out?: Function, err?: Function, cwd?: string }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const out = io.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = io.err ?? ((s) => process.stderr.write(`${s}\n`));
  const fail = (message) => {
    out(JSON.stringify({ error: message }));
    err(`rad-run: ${message}`);
    return EXIT_ERROR;
  };
  const args = parseArgs(argv);
  if (args.error) return fail(`${args.error}\n${USAGE}`);
  try {
    const result = await COMMANDS[args.command]({ repo: io.cwd ?? process.cwd(), ...args.opts });
    out(JSON.stringify(result.ok ? result.event : { reason: result.reason, detail: result.detail }, null, 2));
    return exitFor(result);
  } catch (e) {
    return fail(e.message);
  }
}
