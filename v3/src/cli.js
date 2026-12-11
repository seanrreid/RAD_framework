// rad-lint CLI: static lint by default, executing stage only with --exec.
// Exit codes: 0 clean, 1 lint failures, 2 usage error or unreadable file.

import { readFileSync } from 'node:fs';
import { parseSpec } from './spec.js';
import { lintStatic } from './lint-static.js';
import { runChecks } from './exec.js';

export const EXIT_CLEAN = 0;
export const EXIT_LINT_FAILED = 1;
export const EXIT_USAGE = 2;

const USAGE = 'usage: rad-lint <spec> [--exec] [--cwd <dir>]';

/** Parse argv into { spec, exec, cwd } or { error }. Unknown flags are usage errors. */
export function parseArgs(argv) {
  const opts = { spec: null, exec: false, cwd: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--exec') opts.exec = true;
    else if (arg === '--cwd') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) return { error: '--cwd requires a directory' };
      opts.cwd = value;
    } else if (arg.startsWith('--')) return { error: `unknown option ${arg}` };
    else if (opts.spec === null) opts.spec = arg;
    else return { error: `unexpected extra argument ${arg}` };
  }
  return opts.spec === null ? { error: 'missing <spec> argument' } : opts;
}

const format = (spec, f) => `${spec}:${f.line}: ${f.rule} ${f.message}`;

/**
 * @param {string[]} argv  arguments after the program name
 * @param {{ read?: Function, out?: Function, err?: Function, runChecks?: Function, cwd?: string }} [io]
 * @returns {number} exit code
 */
export function main(argv, io = {}) {
  const read = io.read ?? ((p) => readFileSync(p, 'utf8'));
  const out = io.out ?? ((s) => process.stdout.write(`${s}\n`));
  const err = io.err ?? ((s) => process.stderr.write(`${s}\n`));
  const run = io.runChecks ?? runChecks;

  const args = parseArgs(Array.isArray(argv) ? argv : []);
  if (args.error) {
    err(`rad-lint: ${args.error}\n${USAGE}`);
    return EXIT_USAGE;
  }
  let text;
  try {
    text = read(args.spec);
  } catch (e) {
    err(`rad-lint: cannot read ${args.spec}: ${e.message}`);
    return EXIT_USAGE;
  }
  const parse = parseSpec(text);
  let failures = lintStatic(parse);
  if (failures.length === 0 && args.exec) {
    try {
      failures = run(parse, { cwd: args.cwd ?? io.cwd ?? process.cwd() });
    } catch (e) {
      err(`rad-lint: executing stage failed: ${e.message}`);
      return EXIT_USAGE;
    }
  }
  for (const f of failures) out(format(args.spec, f));
  return failures.length === 0 ? EXIT_CLEAN : EXIT_LINT_FAILED;
}
