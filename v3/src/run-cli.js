// rad-run CLI. One JSON object on stdout. Exit codes: 0 success, 1 refusal (with a `reason`) or a session that
// did not complete, 2 usage error, unreadable log or config, unknown ref, held lock or any unexpected error.
// An error never exits 0.

import { approve, start } from './run.js';
import { launch } from './launch.js';
import { runLoop } from './loop.js';
import { loadQueueCap } from './run-config.js';
import { openRuns, discardRun } from './queue.js';
import { landRun } from './land.js';
import { draft } from './draft.js';
import { cleanRuns } from './clean.js';

export const EXIT_OK = 0;
export const EXIT_REFUSED = 1;
export const EXIT_ERROR = 2;

const USAGE = [
  'usage: rad-run approve --spec <path> [--ref <ref>]',
  '       rad-run start --spec <path> [--ref <ref>] [--config <file>]',
  '       rad-run launch --spec <path> --prompt-file <file> [--run <id>] [--config <file>]',
  '       rad-run run --spec <path> --prompt-file <file> [--run <id>] [--config <file>] [--gate-config <file>]',
  '       rad-run queue [--config <file>]',
  '       rad-run discard --spec <path> --run <id> [--reason <text>]',
  '       rad-run land --spec <path> --run <id> [--config <file>]',
  '       rad-run draft --idea <text> [--spec <path>] [--config <file>]',
  '       rad-run draft --draft <id> --answer <text> [--config <file>]',
  '       rad-run clean [--config <file>]',
].join('\n');
const showQueue = ({ repo, config }) => ({ ok: true, event: { cap: loadQueueCap(config), open: openRuns(repo) } });
const COMMANDS = { approve, start, launch, run: runLoop, queue: showQueue, discard: discardRun, land: landRun, draft, clean: cleanRuns };
const FLAGS = {
  approve: { '--spec': 'spec', '--ref': 'ref' },
  start: { '--spec': 'spec', '--ref': 'ref', '--config': 'config' },
  launch: { '--spec': 'spec', '--prompt-file': 'promptFile', '--run': 'run', '--config': 'config' },
  run: { '--spec': 'spec', '--prompt-file': 'promptFile', '--run': 'run', '--config': 'config', '--gate-config': 'gateConfig' },
  queue: { '--config': 'config' },
  discard: { '--spec': 'spec', '--run': 'run', '--reason': 'reason' },
  land: { '--spec': 'spec', '--run': 'run', '--config': 'config' },
  clean: { '--config': 'config' },
  draft: { '--idea': 'idea', '--spec': 'spec', '--config': 'config', '--draft': 'draftId', '--answer': 'answer' },
};

/** Usage rules for `draft`: either --idea, or --draft with --answer. */
function draftUsage(opts) {
  if (opts.draftId !== undefined) return opts.answer === undefined || opts.idea !== undefined ? { error: '--draft takes --answer and no --idea' } : null;
  if (opts.answer !== undefined) return { error: '--answer needs --draft' };
  return typeof opts.idea === 'string' && opts.idea.trim() !== '' ? null : { error: '--idea is required and must not be empty' };
}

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
    if (Object.hasOwn(opts, key)) return { error: `${rest[i - 1]} was given twice` };
    opts[key] = value;
  }
  if (command === 'draft') return draftUsage(opts) ?? { command, opts };
  if (command !== 'queue' && command !== 'clean' && (typeof opts.spec !== 'string' || opts.spec.trim() === '')) return { error: '--spec is required' };
  if ((command === 'discard' || command === 'land') && !opts.run) return { error: '--run is required' };
  if ((command === 'launch' || command === 'run') && !opts.promptFile) return { error: '--prompt-file is required' };
  return { command, opts };
}

/** Exit code for a result: a refusal, a session that did not complete, or a run that was not delivered, is 1. */
function exitFor(result) {
  if (!result.ok) return EXIT_REFUSED;
  const { event } = result;
  if (event.status) return event.status === 'question' || (event.status === 'drafted' && event.lint.length === 0) ? EXIT_OK : EXIT_REFUSED;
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
    const { ok, ...refusal } = result;
    out(JSON.stringify(ok ? result.event : refusal, null, 2));
    return exitFor(result);
  } catch (e) {
    return fail(e.message);
  }
}
