// Spec fingerprint (M3 R1, R2; PRD R7, R28): a SHA-256 over what the human approved, read from a commit.
// The working tree is never consulted, so an uncommitted edit cannot change what an approval means.

import { createHash } from 'node:crypto';
import { git, resolveCommit } from './git.js';
import { parseSpec } from './spec.js';
import { listField } from './lint-static.js';
import { coveredBy } from './paths.js';

const LIST_FIELDS = ['Scope', 'Deletes', 'Frozen', 'Edits-tests', 'Credentials'];
const DEFAULT_VALUE = 'default';
const LS_TREE_ENTRY_RE = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/;

const collapse = (text) => String(text).replace(/\s+/g, ' ').trim();
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Whitespace-normalised scalar header value; an absent value means the size default (PRD R13, R33). */
function scalarField(parse, name) {
  const raw = parse.fields[name]?.value;
  const value = raw === undefined ? '' : collapse(raw);
  return value === '' ? DEFAULT_VALUE : value;
}

function sortedList(parse, name) {
  return listField(parse, name).map(collapse).sort();
}

function checkEntry(check) {
  return {
    id: check.id,
    cites: [...check.cites].sort(),
    command: collapse(check.command),
    baseline: check.baseline ? collapse(check.baseline.reason) : null,
  };
}

/** The approved content of a parsed spec, independent of order, whitespace and line positions. */
function specContent(parse) {
  const content = {
    budget: scalarField(parse, 'Budget'),
    reviewBudget: scalarField(parse, 'Review budget'),
    rules: parse.rules.map((r) => ({ id: r.id, text: collapse(r.text) })).sort(byId),
    edgeCases: parse.edgeCases.map((e) => ({ id: e.id, text: collapse(e.text) })).sort(byId),
    notApplicable: parse.naLines.map((n) => `${n.category}: ${collapse(n.reason)}`).sort(),
    checks: parse.checks.map(checkEntry).sort(byId),
  };
  for (const name of LIST_FIELDS) content[name] = sortedList(parse, name);
  return content;
}

/** Tracked files at `sha` matching the Frozen globs, as [path, blob id] pairs. */
function frozenFiles(repo, sha, frozen) {
  if (frozen.length === 0) return [];
  return git(repo, ['ls-tree', '-r', '-z', sha]).split('\0').filter(Boolean)
    .map((entry) => LS_TREE_ENTRY_RE.exec(entry))
    .filter((m) => m && coveredBy(m[2], frozen))
    .map((m) => [m[2], m[1]])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/**
 * Fingerprint the spec at `specPath` as committed at `commit`.
 * @throws when the commit or the spec does not exist, or the spec does not parse
 * @returns {string} 64-character SHA-256 hex digest
 */
export function specFingerprint(repo, commit, specPath) {
  const sha = resolveCommit(repo, commit);
  const parse = parseSpec(git(repo, ['show', `${sha}:${specPath}`]));
  if (parse.ok === false) throw new Error(`cannot fingerprint ${specPath}: ${parse.failures[0].message}`);
  const content = specContent(parse);
  const files = frozenFiles(repo, sha, content.Frozen);
  return createHash('sha256').update(JSON.stringify({ ...content, frozenFiles: files })).digest('hex');
}
