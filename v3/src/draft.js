// rad-run draft (M5c; PRD R1, R2, R24-R26, R31): one model session in a throwaway clone, with read, search and write
// tools only. The model's output reaches the repository only after code has checked that it wrote nothing but the
// spec and new files its own `Frozen:` list covers. Never approves, starts, commits, pushes or logs.

import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { logDir } from './events.js';
import { runDir, watch } from './launch.js';
import { loadDraftConfig, DEFAULT_RUN_CONFIG_PATH } from './run-config.js';
import { buildSessionArgs, sessionEnv, summarizeStream, classify } from './session.js';
import { parseSpec } from './spec.js';
import { runChecks, scrubbedEnv, makeThrowawayHome } from './exec.js';
import { readSetup, runSetup } from './setup.js';
import { lintStatic, listField } from './lint-static.js';
import { normalisePath, coveredBy } from './paths.js';

const DRAFT_TOOLS = 'Read,Glob,Grep,Write';
const SLUG_WORDS = 6;
const QUESTION_PREFIX = 'QUESTION:';
const DRAFT_ID_RE = /^draft-[0-9a-f]{8}$/;
const PROMPT_PATH = fileURLToPath(new URL('../prompt/draft.md', import.meta.url));
const TEMPLATE_PATH = fileURLToPath(new URL('../prompt/spec-template.md', import.meta.url));
const NO_FURTHER = 'No further question is allowed: finish the draft now with your best assumptions, recorded under Assumptions.';

const refuse = (reason, detail, extra = {}) => ({ ok: false, reason, detail, ...extra });
const slugOf = (idea) => idea.trim().split(/\s+/).slice(0, SLUG_WORDS).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'draft';
const render = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]);

/** The spec path: given or derived, normalised, inside the repository and outside .git. Throws a usage error. */
function specPathOf(idea, given) {
  const n = normalisePath(given ?? `docs/specs/${slugOf(idea)}.md`);
  if (!n.ok || n.path.endsWith('/') || n.path.split('/')[0] === '.git') throw new Error(`--spec ${given}: must be a file path inside the repository, outside .git`);
  return n.path;
}

/** Spec paths with an event log: completed in the PRD's sense (R25), whatever their state. */
function completedSpecs(repo) {
  const dir = logDir(repo);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => decodeURIComponent(n.slice(0, -'.jsonl'.length)));
}

/** True when the idea names `path` as a whole path, not as the tail of a longer one. */
const namesPath = (idea, path) => new RegExp(`(?<![\\w./-])${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-])`).test(idea);

/** Clone HEAD, drop the completed specs the idea does not name (uncommitted, so HEAD stays the repo's HEAD). */
function makeClone(repo, dir, idea) {
  const work = join(dir, 'work');
  mkdirSync(dir, { recursive: true });
  git(dir, ['clone', '-q', '--', repo, work]);
  git(work, ['remote', 'remove', 'origin']);
  const omitted = completedSpecs(repo).filter((p) => !namesPath(idea, p) && existsSync(join(work, p)));
  for (const p of omitted) rmSync(join(work, p), { force: true });
  return { work, omitted };
}

/** Every path the session changed in the clone, with whether HEAD has it; omitted completed specs are not changes. */
function changedPaths(work, omitted) {
  const tokens = git(work, ['status', '--porcelain', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i].slice(0, 2);
    const path = tokens[i].slice(3);
    if (/[RC]/.test(code)) out.push({ path: tokens[++i], isNew: false });
    if (code === ' D' && omitted.includes(path)) continue;
    out.push({ path, isNew: code === '??' });
  }
  return out;
}

/** R7: split the changes into allowed (the spec, new files its Frozen list covers) and offending paths. */
function checkBounds(work, spec, omitted) {
  const changes = changedPaths(work, omitted);
  const specFile = join(work, spec);
  const frozen = existsSync(specFile) ? listField(parseSpec(readFileSync(specFile, 'utf8')), 'Frozen') : [];
  const allowed = changes.filter((c) => c.isNew && (c.path === spec || coveredBy(c.path, frozen)) && lstatSync(join(work, c.path)).isFile());
  const bad = changes.filter((c) => !allowed.includes(c)).map((c) => c.path).sort();
  return { allowed: allowed.map((c) => c.path), bad, hasSpec: allowed.some((c) => c.path === spec) };
}

function copyOut(top, work, paths) {
  for (const p of paths) {
    mkdirSync(dirname(join(top, p)), { recursive: true });
    copyFileSync(join(work, p), join(top, p));
  }
}

/** Static lint of the drafted spec; when clean, the executing lint runs its checks in the draft's workspace. */
function lintDrafted(top, work, spec) {
  const parsed = parseSpec(readFileSync(join(top, spec), 'utf8'));
  const problems = lintStatic(parsed);
  if (problems.length > 0) return problems;
  const home = makeThrowawayHome();
  try {
    const env = scrubbedEnv({ home: home.dir });
    const bad = runSetup(readSetup(top, 'HEAD'), { cwd: work, env });
    if (bad) return [{ line: 0, rule: 'setup-failed', message: bad.detail }];
    return runChecks(parsed, { cwd: work, env });
  } finally {
    home.cleanup();
  }
}

/** What to do with a finished (or stopped) session's files: refuse, or copy them and describe them. */
function deliver({ top, work, spec, omitted, verdict, summary, draftId }) {
  const completed = verdict.outcome === 'completed';
  if (completed && !existsSync(join(work, spec))) return refuse('no-spec', `the session wrote no spec at ${spec}`);
  const { allowed, bad, hasSpec } = checkBounds(work, spec, omitted);
  if (bad.length > 0) return refuse('out-of-bounds', `the session changed paths it may not: ${bad.join(', ')}`, { paths: bad });
  const clash = allowed.filter((p) => existsSync(join(top, p)));
  if (clash.length > 0) return refuse('exists', `already in the repository, nothing copied: ${clash.join(', ')}`, { paths: clash });
  copyOut(top, work, allowed);
  const lint = completed && hasSpec ? lintDrafted(top, work, spec) : [];
  const status = completed ? 'drafted' : verdict.outcome;
  return { ok: true, event: { status, draftId, spec, files: allowed, lint, costUsd: summary.costUsd, message: verdict.message } };
}

async function runSession({ cfg, dir, work, prompt, resumeId = null, usd }) {
  const watched = await watch({
    command: cfg.claudePath, cwd: work, env: sessionEnv(process.env, join(dir, 'gh-empty')), ceilingMs: cfg.draft.minutes * 60_000,
    args: buildSessionArgs({ model: cfg.model, prompt, usd, timeOnly: cfg.timeOnly, resumeId, tools: DRAFT_TOOLS }),
    blockedFile: join(dir, 'no-blocked.json'), onLine: () => {},
  });
  writeFileSync(join(dir, 'stream.jsonl'), watched.stdout);
  writeFileSync(join(dir, 'stderr.txt'), watched.stderr);
  const summary = summarizeStream(watched.stdout.split('\n'));
  const verdict = classify({ summary, exitCode: watched.exitCode, timedOut: watched.timedOut, model: cfg.model });
  return { summary, verdict };
}

const questionOf = (summary) => (summary.resultText.trimStart().startsWith(QUESTION_PREFIX) ? summary.resultText.trimStart().slice(QUESTION_PREFIX.length).trim() : null);
const saveState = (dir, state) => writeFileSync(join(dir, 'state.json'), JSON.stringify(state, null, 2));

/** After a session: a question, or the files. `answered` is true when this was the resumed session. */
function conclude(ctx, { summary, verdict }, answered) {
  const asked = verdict.outcome === 'completed' ? questionOf(summary) : null;
  const costUsd = summary.costUsd;
  if (asked !== null && answered) {
    saveState(ctx.dir, { ...ctx.state, pending: false, costUsd });
    return { ok: true, event: { status: 'second-question', draftId: ctx.draftId, question: asked, costUsd } };
  }
  if (asked !== null) {
    saveState(ctx.dir, { ...ctx.state, sessionId: summary.sessionId, pending: true, costUsd });
    return { ok: true, event: { status: 'question', draftId: ctx.draftId, question: asked, costUsd } };
  }
  saveState(ctx.dir, { ...ctx.state, pending: false, costUsd });
  return deliver({ ...ctx, verdict, summary });
}

function startDraft({ repo, idea, spec, configPath }) {
  if (typeof idea !== 'string' || idea.trim() === '') throw new Error('--idea is required and must not be empty');
  const specPath = specPathOf(idea, spec);
  const cfg = loadDraftConfig(configPath);
  const top = git(repo, ['rev-parse', '--show-toplevel']).trim();
  if (existsSync(join(top, specPath))) return { refusal: refuse('exists', `${specPath} already exists`) };
  const draftId = `draft-${randomBytes(4).toString('hex')}`;
  const dir = runDir(repo, join('drafts', draftId), cfg.runsRoot);
  const { work, omitted } = makeClone(top, dir, idea);
  mkdirSync(join(dir, 'gh-empty'), { recursive: true });
  const prompt = render(readFileSync(PROMPT_PATH, 'utf8'), { idea: idea.trim(), spec: specPath, template: readFileSync(TEMPLATE_PATH, 'utf8').trimEnd() });
  return { cfg, ctx: { top, dir, work, spec: specPath, omitted, draftId, state: { draftId, idea: idea.trim(), spec: specPath, omitted } }, prompt };
}

function resumeDraft({ repo, draftId, answer, configPath }) {
  if (typeof answer !== 'string' || answer.trim() === '') throw new Error('--answer is required and must not be empty');
  const cfg = loadDraftConfig(configPath);
  const top = git(repo, ['rev-parse', '--show-toplevel']).trim();
  const dir = runDir(repo, join('drafts', String(draftId)), cfg.runsRoot);
  if (!DRAFT_ID_RE.test(String(draftId)) || !existsSync(join(dir, 'state.json'))) return { refusal: refuse('no-draft', `no draft ${draftId}`) };
  const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
  if (!state.pending) return { refusal: refuse('no-question', `${draftId} has no unanswered question`) };
  const ctx = { top, dir, work: join(dir, 'work'), spec: state.spec, omitted: state.omitted, draftId, state };
  return { cfg, ctx, resumeId: state.sessionId, prompt: `${answer.trim()}\n\n${NO_FURTHER}`, usd: Math.max(cfg.draft.usd - (state.costUsd ?? 0), 0.01) };
}

/**
 * Draft a spec for an idea, or continue a draft with the answer to its question.
 * @returns {Promise<{ok: true, event: object} | {ok: false, reason: string, detail: string}>}
 * @throws on a usage error, an unusable config or an unexpected failure; nothing is copied in that case
 */
export async function draft({ repo, idea, spec, config: configPath = DEFAULT_RUN_CONFIG_PATH, draftId, answer }) {
  const resuming = draftId !== undefined;
  const plan = resuming ? resumeDraft({ repo, draftId, answer, configPath }) : startDraft({ repo, idea, spec, configPath });
  if (plan.refusal) return plan.refusal;
  const session = await runSession({ cfg: plan.cfg, dir: plan.ctx.dir, work: plan.ctx.work, prompt: plan.prompt, resumeId: plan.resumeId, usd: plan.usd ?? plan.cfg.draft.usd });
  return conclude(plan.ctx, session, resuming);
}
