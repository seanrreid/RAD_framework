// The model-free end gate (M2 R8-R15; PRD R15-R18, R32-R35). Judges; never fixes, retries or merges.

import { parseSpec } from './spec.js';
import { lintStatic, computeSize, listField } from './lint-static.js';
import { loadGateConfig } from './config.js';
import { resolveBudget } from './budget.js';
import { reviewableLines } from './measure.js';
import { scanWeakening } from './weaken.js';
import { makeCheckout, restoreFrozen } from './checkout.js';
import { runSpecChecks } from './checks.js';
import { readSetup } from './setup.js';
import { nameStatus } from './diff.js';
import { git, resolveCommit } from './git.js';
import { coveredBy, normalisePath } from './paths.js';

const emptyResult = () => ({
  pass: false, failures: [], tamper: [], findings: [], reviewableLines: 0, budget: 0, perFile: [], checks: [],
});

function specLists(parse) {
  return {
    scope: listField(parse, 'Scope'),
    frozen: listField(parse, 'Frozen'),
    deletes: listField(parse, 'Deletes'),
    editsTests: listField(parse, 'Edits-tests'),
  };
}

/** R11: scope, undeclared deletions and an empty diff, judged on the real diff (renames as delete + add). */
function diffFailures({ repo, base, tip, specPath, lists }) {
  const changed = nameStatus(repo, base, tip, { renames: false })
    .filter((e) => e.path !== specPath && !coveredBy(e.path, lists.frozen));
  const failures = [];
  for (const entry of changed) {
    if (!coveredBy(entry.path, lists.scope)) failures.push({ reason: 'out-of-scope', path: entry.path });
    if (entry.status === 'D' && !coveredBy(entry.path, lists.deletes)) {
      failures.push({ reason: 'unlisted-deletion', path: entry.path });
    }
  }
  if (changed.length === 0) failures.push({ reason: 'empty-diff' });
  return failures;
}

/** R12, R13: the review budget and the weakening scan over the same diff. */
function judgeDiff({ repo, base, tip, specPath, parse, lists, config, result }) {
  const size = computeSize(parse).size;
  result.budget = resolveBudget({ size, value: parse.fields['Review budget']?.value, config });
  const lines = reviewableLines({ repo, snapshot: base, head: tip, frozen: lists.frozen, specPath, config });
  result.reviewableLines = lines.total;
  result.perFile = lines.perFile;
  if (lines.total > result.budget) {
    result.failures.push({
      reason: 'over-review-budget', detail: `${lines.total} reviewable lines exceed the budget of ${result.budget}`,
    });
  }
  const weak = scanWeakening({
    repo, snapshot: base, head: tip, frozen: lists.frozen, editsTests: lists.editsTests, config,
  });
  result.failures.push(...weak.failures.map((f) => ({ reason: 'weakening', ...f })));
  result.findings.push(...weak.findings);
}

function readSpec(repo, base, specPath) {
  const normalised = normalisePath(specPath);
  if (!normalised.ok) throw new Error(`--spec: ${normalised.error}`);
  return git(repo, ['show', `${base}:${normalised.path}`]);
}

/**
 * Judge `head` against the spec and frozen files at `snapshot`.
 * Throws on usage or environment errors (unknown ref, bad config, git missing); a spec that does
 * not lint, or a change that fails, is a normal result with `pass: false`.
 * @param {{ repo: string, specPath: string, snapshot: string, head: string, configPath?: string }} opts
 */
export function runGate({ repo, specPath, snapshot, head, configPath }) {
  const config = loadGateConfig(configPath);
  const base = resolveCommit(repo, snapshot);
  const tip = resolveCommit(repo, head);
  const parse = parseSpec(readSpec(repo, base, specPath));
  const result = emptyResult();
  const lintFailures = lintStatic(parse, { config });
  if (lintFailures.length > 0) {
    result.failures.push({ reason: 'spec-lint', detail: lintFailures.map((f) => `line ${f.line}: ${f.message}`).join('; ') });
    return result;
  }
  const lists = specLists(parse);
  const checkout = makeCheckout(repo, tip, base);
  try {
    result.tamper = restoreFrozen({ repo, work: checkout.dir, base, tip, frozen: lists.frozen });
    const ran = runSpecChecks(parse, checkout.dir, readSetup(repo, base));
    result.checks = ran.checks;
    result.failures.push(...ran.failures);
  } finally {
    checkout.cleanup();
  }
  result.failures.push(...diffFailures({ repo, base, tip, specPath: normalisePath(specPath).path, lists }));
  judgeDiff({ repo, base, tip, specPath: normalisePath(specPath).path, parse, lists, config, result });
  result.pass = result.failures.length === 0;
  return result;
}
