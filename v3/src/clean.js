// rad-run clean: removes the folders and Claude Code transcripts of landed and discarded runs, and of finished drafts.
// It records nothing and touches no ref. Every log and the config are read before anything is removed (fail closed).

import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { logDir, readEvents } from './events.js';
import { runDir } from './launch.js';
import { loadRunsRoot } from './run-config.js';

const LOG_SUFFIX = '.jsonl';
const DRAFT_ID = /^draft-[0-9a-f]{8}$/;
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/** Claude Code names a session's project folder after the workspace path, every other character becoming a dash. */
const projectDir = (home, work) => join(home, '.claude', 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
const lexists = (path) => { try { lstatSync(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const isSegment = (id) => typeof id === 'string' && SAFE_NAME.test(id) && id !== '.' && id !== '..';

/** Closed runs from every log: delivered, then landed or discarded, with the sessions they recorded. */
function closedRuns(repo) {
  const dir = logDir(repo);
  const found = [];
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(LOG_SUFFIX)) continue;
    const spec = decodeURIComponent(name.slice(0, -LOG_SUFFIX.length));
    const events = readEvents(repo, spec);
    const byRun = new Map();
    for (const e of events) {
      const r = byRun.get(e.runId) ?? { delivered: false, state: null, sessions: [] };
      byRun.set(e.runId, r);
      if (e.type === 'run-end' && e.result === 'delivered') r.delivered = true;
      if ((e.type === 'landed' || e.type === 'discarded') && r.delivered) r.state = e.type;
      if (e.type === 'session-end' && typeof e.sessionId === 'string') r.sessions.push(e.sessionId);
    }
    for (const [runId, r] of byRun) if (r.delivered && r.state) found.push({ runId, spec, state: r.state, sessions: [...new Set(r.sessions)] });
  }
  return found;
}

/** Finished drafts to remove, and drafts that cannot be read. Nothing is removed here. */
function plannedDrafts(draftsDir) {
  const finished = [];
  const skipped = [];
  if (!lexists(draftsDir)) return { finished, skipped };
  for (const entry of readdirSync(draftsDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isDirectory() || !DRAFT_ID.test(entry.name)) continue;
    const statePath = join(draftsDir, entry.name, 'state.json');
    if (!lexists(statePath)) continue;
    let state;
    try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch { state = null; }
    if (state === null || typeof state !== 'object' || Array.isArray(state)) skipped.push({ draftId: entry.name, reason: 'unreadable-draft' });
    else if (state.pending === false) finished.push(entry.name);
  }
  return { finished, skipped };
}

export function cleanRuns({ repo, config }) {
  if (process.env.RAD_RUN_DIR) return { ok: false, reason: 'inside-session', detail: 'cleaning is a human step and cannot run inside a model session' };
  const runsRoot = loadRunsRoot(config);
  const runs = closedRuns(repo);
  const home = process.env.HOME || homedir();
  const repoFolder = dirname(runDir(repo, 'x', runsRoot));
  const draftsDir = join(repoFolder, 'drafts');
  const plan = plannedDrafts(draftsDir);

  const cleaned = [];
  const skipped = [];
  for (const run of runs) {
    if (!isSegment(run.runId) || run.runId === 'drafts') { skipped.push({ runId: run.runId, reason: 'unsafe-run-id' }); continue; }
    const directory = runDir(repo, run.runId, runsRoot);
    let transcripts = 0;
    for (const id of run.sessions) {
      if (!isSegment(id)) continue;
      const file = join(projectDir(home, join(directory, 'work')), `${id}${LOG_SUFFIX}`);
      if (lexists(file)) { rmSync(file, { force: true }); transcripts++; }
    }
    const folderThere = lexists(directory);
    if (folderThere) rmSync(directory, { recursive: true, force: true });
    if (folderThere || transcripts > 0) cleaned.push({ runId: run.runId, spec: run.spec, state: run.state, directory, transcripts });
  }

  const drafts = [];
  for (const draftId of plan.finished) {
    const directory = join(draftsDir, draftId);
    const proj = projectDir(home, join(directory, 'work'));
    const hadProject = lexists(proj);
    if (hadProject) rmSync(proj, { recursive: true, force: true });
    rmSync(directory, { recursive: true, force: true });
    drafts.push({ draftId, directory, transcripts: hadProject });
  }
  return { ok: true, event: { cleaned, drafts, skipped: [...skipped, ...plan.skipped] } };
}
