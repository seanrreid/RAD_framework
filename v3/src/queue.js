// The review queue (M4c-2 R3; PRD R37): delivered runs still waiting for a human, read from every spec's log.
// Fail closed: one unreadable log anywhere makes the whole count fail.

import { existsSync, readdirSync } from 'node:fs';
import { appendEvent, logDir, readEvents } from './events.js';

const LOG_SUFFIX = '.jsonl';
const CLOSING_TYPES = ['landed', 'discarded'];

/** The spec path a log file belongs to; lock files and anything else are not logs. */
const specOfLogFile = (name) => (name.endsWith(LOG_SUFFIX) ? decodeURIComponent(name.slice(0, -LOG_SUFFIX.length)) : null);

/**
 * Delivered runs that are neither landed nor discarded, oldest delivery first.
 * @returns {Array<{runId: string, spec: string, head: string|null, deliveredAt: string}>}
 * @throws when any log cannot be read
 */
export function openRuns(repo) {
  const dir = logDir(repo);
  if (!existsSync(dir)) return [];
  const delivered = [];
  const closed = new Set();
  for (const name of readdirSync(dir).sort()) {
    const spec = specOfLogFile(name);
    if (spec === null) continue;
    for (const e of readEvents(repo, spec)) {
      if (e.type === 'run-end' && e.result === 'delivered') delivered.push({ runId: e.runId, spec, head: e.head ?? null, deliveredAt: e.at });
      if (CLOSING_TYPES.includes(e.type)) closed.add(e.runId);
    }
  }
  return delivered
    .filter((run) => !closed.has(run.runId))
    .sort((a, b) => (a.deliveredAt < b.deliveredAt ? -1 : a.deliveredAt > b.deliveredAt ? 1 : 0));
}

/** Refuse `start` when the queue is at or over the cap, naming the open runs. */
export function queueRefusal(repo, cap) {
  const open = openRuns(repo);
  if (open.length < cap) return null;
  const names = open.map((r) => `${r.runId} (${r.spec})`).join(', ');
  return { ok: false, reason: 'queue-full', detail: `${open.length} delivered runs await review, the cap is ${cap}: ${names}`, open };
}

/** Discard an open run (M4c-2 R6): records the decision only; the workspace and branch are left alone. */
export function discardRun({ repo, spec, run, reason }) {
  const events = readEvents(repo, spec);
  if (!events.some((e) => e.type === 'run-end' && e.runId === run)) {
    return { ok: false, reason: 'no-run', detail: `no finished run ${run} in the log of ${spec}` };
  }
  if (!openRuns(repo).some((r) => r.runId === run)) return { ok: false, reason: 'not-open', detail: `${run} is not waiting for review` };
  return { ok: true, event: appendEvent(repo, spec, { type: 'discarded', runId: run, spec, reason: reason ?? null }) };
}
