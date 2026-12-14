// rad-run CLI. One JSON object on stdout. Exit codes: 0 success, 1 refusal (with a `reason`),
// 2 usage error, unreadable log, unknown ref, held lock or any unexpected error. An error never exits 0.

import { approve, start } from './run.js';

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_ERROR = 2;

const USAGE = 'usage: rad-run <approve|start> --spec <path> [--ref <ref>]';
const COMMANDS = { approve, start };
const VALUE_FLAGS = { '--spec': 'spec', '--ref': 'ref' };

/** Parse argv into { command, opts } or { error }. Unknown flags and missing values are errors. */
export function parseArgs(argv) {
  const [command, ...rest] = Array.isArray(argv) ? argv : [];
  if (!Object.hasOwn(COMMANDS, command ?? '')) return { error: `unknown or missing command ${JSON.stringify(command ?? '')}` };
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const key = VALUE_FLAGS[rest[i]];
    if (!key) return { error: `unexpected argument ${rest[i]}` };
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) return { error: `${rest[i - 1]} requires a value` };
    opts[key] = value;
  }
  if (typeof opts.spec !== 'string' || opts.spec.trim() === '') return { error: '--spec is required' };
  return { command, opts };
}

/**
 * @param {string[]} argv  arguments after the program name
 * @param {{ out?: Function, err?: Function, cwd?: string }} [io]
 * @returns {number} exit code
 */
export function main(argv, io = {}) {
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
    const result = COMMANDS[args.command]({ repo: io.cwd ?? process.cwd(), ...args.opts });
    out(JSON.stringify(result.ok ? result.event : { reason: result.reason, detail: result.detail }, null, 2));
    return result.ok ? EXIT_OK : EXIT_REFUSED;
  } catch (e) {
    return fail(e.message);
  }
}
