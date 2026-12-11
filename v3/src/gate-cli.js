// rad-gate CLI. Exit codes: 0 pass, 1 gate failure, 2 usage error, unreadable input or any unexpected error.
// An error never exits 0: every throw below main()'s try block becomes exit 2.

import { runGate } from './gate.js';
import { backtest } from './backtest.js';
import { loadGateConfig } from './config.js';

export const EXIT_PASS = 0;
export const EXIT_FAIL = 1;
export const EXIT_ERROR = 2;

const USAGE = [
  'usage: rad-gate --spec <path> --snapshot <ref> --head <ref> [--repo <dir>] [--config <file>]',
  '       rad-gate budget <rev-range> [--repo <dir>] [--config <file>]',
].join('\n');

const VALUE_FLAGS = { '--repo': 'repo', '--spec': 'spec', '--snapshot': 'snapshot', '--head': 'head', '--config': 'config' };

/** Parse argv into { command, opts } or { error }. Unknown flags and missing values are errors. */
export function parseArgs(argv) {
  const [first, ...rest] = Array.isArray(argv) ? argv : [];
  const command = first === 'budget' ? 'budget' : 'gate';
  const tokens = command === 'budget' ? rest : [first, ...rest].filter((t) => t !== undefined);
  const opts = { repo: process.cwd() };
  const positional = [];
  for (let i = 0; i < tokens.length; i++) {
    const key = VALUE_FLAGS[tokens[i]];
    if (key) {
      const value = tokens[++i];
      if (value === undefined || value.startsWith('--')) return { error: `${tokens[i - 1]} requires a value` };
      opts[key] = value;
    } else if (tokens[i].startsWith('--')) return { error: `unknown option ${tokens[i]}` };
    else positional.push(tokens[i]);
  }
  return validate(command, opts, positional);
}

function validate(command, opts, positional) {
  if (command === 'budget') {
    if (positional.length !== 1) return { error: 'budget needs exactly one <rev-range>' };
    return { command, opts: { ...opts, range: positional[0] } };
  }
  if (positional.length > 0) return { error: `unexpected argument ${positional[0]}` };
  for (const need of ['spec', 'snapshot', 'head']) if (!opts[need]) return { error: `missing --${need}` };
  return { command, opts };
}

/**
 * @param {string[]} argv  arguments after the program name
 * @param {{ out?: Function, err?: Function }} [io]
 * @returns {number} exit code
 */
export function main(argv, io = {}) {
  const out = io.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = io.err ?? ((s) => process.stderr.write(`${s}\n`));
  const args = parseArgs(argv);
  if (args.error) {
    err(`rad-gate: ${args.error}\n${USAGE}`);
    return EXIT_ERROR;
  }
  try {
    const { opts } = args;
    if (args.command === 'budget') {
      const config = loadGateConfig(opts.config);
      out(JSON.stringify(backtest({ repo: opts.repo, range: opts.range, config }), null, 2));
      return EXIT_PASS;
    }
    const result = runGate({
      repo: opts.repo, specPath: opts.spec, snapshot: opts.snapshot, head: opts.head, configPath: opts.config,
    });
    out(JSON.stringify(result, null, 2));
    return result.pass ? EXIT_PASS : EXIT_FAIL;
  } catch (e) {
    err(`rad-gate: ${e.message}`);
    return EXIT_ERROR;
  }
}
