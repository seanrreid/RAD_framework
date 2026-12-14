// Append-only, hash-chained event log per spec (M3 R3-R5; PRD R21).
// Lives in the git common directory: outside the working tree, so no branch carries it and no diff sees it.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, appendFileSync, mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { git } from './git.js';
import { normalisePath } from './paths.js';

export const EVENT_TYPES = Object.freeze(['approved', 'run-start', 'session-start', 'session-end', 'blocked', 'gate-result', 'run-end', 'landed', 'discarded']);
const ZERO_HASH = '0'.repeat(64);
const RESERVED_KEYS = ['seq', 'type', 'at', 'prev'];
const LOCK_SUFFIX = '.lock';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The directory holding every spec's log for this repository. */
export function logDir(repo) {
  const common = git(repo, ['rev-parse', '--git-common-dir']).trim();
  return join(resolve(repo, common), 'rad-v3', 'events');
}

/** Absolute path of the log for `specPath`. */
export function logPath(repo, specPath) {
  const spec = normalisePath(specPath);
  if (!spec.ok) throw new Error(`bad spec path "${specPath}": ${spec.error}`);
  return join(logDir(repo), `${encodeURIComponent(spec.path)}.jsonl`);
}

function checkLine(raw, lineNo, previous) {
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return 'is not valid JSON';
  }
  if (event === null || typeof event !== 'object' || Array.isArray(event)) return 'is not a JSON object';
  if (event.seq !== lineNo) return `has seq ${event.seq}, expected ${lineNo}`;
  if (!EVENT_TYPES.includes(event.type)) return `has unknown type ${JSON.stringify(event.type)}`;
  const expectedPrev = previous === null ? ZERO_HASH : sha256(previous);
  if (event.prev !== expectedPrev) return 'does not chain to the previous line';
  return { event };
}

/** Read and verify the whole log. Throws, naming the first bad line, on any damage (fail closed). */
function readLog(path) {
  if (!existsSync(path)) return { events: [], lastLine: null };
  const rows = readFileSync(path, 'utf8').split('\n');
  if (rows[rows.length - 1] === '') rows.pop();
  const events = [];
  rows.forEach((raw, i) => {
    const checked = checkLine(raw, i + 1, i === 0 ? null : rows[i - 1]);
    if (typeof checked === 'string') throw new Error(`event log ${path}: line ${i + 1} ${checked}`);
    events.push(checked.event);
  });
  return { events, lastLine: rows.length === 0 ? null : rows[rows.length - 1] };
}

/** All events for a spec, oldest first; [] when there is no log. Throws when the log is damaged. */
export function readEvents(repo, specPath) {
  return readLog(logPath(repo, specPath)).events;
}

/** The latest `run-start` event for a spec, or null. */
export function latestRunStart(repo, specPath) {
  return readEvents(repo, specPath).filter((e) => e.type === 'run-start').pop() ?? null;
}

function acquireLock(lock) {
  mkdirSync(dirname(lock), { recursive: true });
  try {
    closeSync(openSync(lock, 'wx'));
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`event log is locked (${lock}); remove it if no rad-run is running`);
    throw e;
  }
}

/**
 * Append one event. Only adds bytes; never rewrites. Fails, writing nothing, on a damaged log or a held lock.
 * @returns {object} the stored event
 */
export function appendEvent(repo, specPath, fields) {
  if (!EVENT_TYPES.includes(fields?.type)) throw new Error(`unknown event type ${JSON.stringify(fields?.type)}`);
  const path = logPath(repo, specPath);
  const lock = `${path}${LOCK_SUFFIX}`;
  acquireLock(lock);
  try {
    const { events, lastLine } = readLog(path);
    const extra = Object.fromEntries(Object.entries(fields).filter(([k]) => !RESERVED_KEYS.includes(k)));
    const event = {
      seq: events.length + 1, type: fields.type, at: new Date().toISOString(),
      prev: lastLine === null ? ZERO_HASH : sha256(lastLine), ...extra,
    };
    appendFileSync(path, `${JSON.stringify(event)}\n`);
    return event;
  } finally {
    unlinkSync(lock);
  }
}
