// Check-weakening scan (M2 R6, R7; PRD R35): the shortest path to green is often a weaker check.

import { coveredBy } from './paths.js';
import { git, resolveObject } from './git.js';
import { nameStatus, addedLines } from './diff.js';
import { SIGNALS, THRESHOLD_KEY_PATTERN } from './weakening-signals.js';

const CONFIG_FILE_RE = /\.(?:json|ya?ml)$/i;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const YAML_LINE_RE = /^(\s*)(?:-\s+)?([^\s#:][^:#]*?)\s*:\s*(.*?)\s*$/;

const hit = (signal, path, line, oldPath) => ({ signal, path, line, oldPath });

function testFileHits(entries, frozen, config) {
  return entries
    .filter((e) => !coveredBy(e.path, frozen))
    .filter((e) => 'MRDT'.includes(e.status) && coveredBy(e.oldPath ?? e.path, config.testPaths))
    .map((e) => hit(e.status === 'D' ? 'test-deleted' : 'test-edited', e.path, undefined, e.oldPath));
}

function lineHits(repo, base, tip, frozen) {
  return addedLines(repo, base, tip)
    .filter((a) => !coveredBy(a.path, frozen))
    .flatMap((a) => SIGNALS.filter((s) => s.pattern.test(a.text)).map((s) => hit(s.id, a.path, a.line)));
}

function jsonLeaves(value, trail, out) {
  if (typeof value === 'number') out.set(trail.join('.'), { trail, value });
  else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) jsonLeaves(child, [...trail, key], out);
  }
  return out;
}

function yamlLeaves(text) {
  const out = new Map();
  const stack = [];
  for (const raw of text.split('\n')) {
    const m = YAML_LINE_RE.exec(raw);
    if (!m || raw.trim().startsWith('#')) continue;
    const indent = m[1].length;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const value = m[3].replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '');
    if (value === '') stack.push({ indent, key: m[2] });
    else if (NUMBER_RE.test(value)) {
      const trail = [...stack.map((s) => s.key), m[2]];
      out.set(trail.join('.'), { trail, value: Number(value) });
    }
  }
  return out;
}

function leavesOf(path, text) {
  if (/\.json$/i.test(path)) {
    try { return jsonLeaves(JSON.parse(text), [], new Map()); } catch { return new Map(); }
  }
  return yamlLeaves(text);
}

function showFile(repo, object, path) {
  try { return git(repo, ['show', `${object}:${path}`]); } catch { return null; }
}

function thresholdHits(repo, base, tip, entries, frozen) {
  const hits = [];
  for (const e of entries) {
    if (e.status !== 'M' || !CONFIG_FILE_RE.test(e.path) || coveredBy(e.path, frozen)) continue;
    const before = showFile(repo, base, e.path);
    const after = showFile(repo, tip, e.path);
    if (before === null || after === null) continue;
    const old = leavesOf(e.path, before);
    for (const [key, next] of leavesOf(e.path, after)) {
      const prev = old.get(key);
      if (prev && next.value < prev.value && next.trail.some((k) => THRESHOLD_KEY_PATTERN.test(k))) {
        hits.push(hit('threshold-lowered', e.path));
      }
    }
  }
  return hits;
}

const sortKey = (h) => `${h.path}\0${h.signal}\0${String(h.line ?? 0).padStart(9, '0')}`;

function publicHit({ signal, path, line }) {
  return line === undefined ? { signal, path } : { signal, path, line };
}

/**
 * Scan the diff between two commits for weakening signals. A signal whose file is named in
 * `editsTests` is a finding (reported); any other is a failure (R7).
 * @returns {{ failures: Array<{signal:string, path:string, line?:number}>, findings: Array<{signal:string, path:string, line?:number}> }}
 */
export function scanWeakening({ repo, snapshot, head, frozen = [], editsTests = [], config }) {
  const base = resolveObject(repo, snapshot);
  const tip = resolveObject(repo, head);
  const entries = nameStatus(repo, base, tip);
  const hits = [
    ...testFileHits(entries, frozen, config),
    ...lineHits(repo, base, tip, frozen),
    ...thresholdHits(repo, base, tip, entries, frozen),
  ].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const declared = new Set(editsTests);
  const isDeclared = (h) => declared.has(h.path) || (h.oldPath !== undefined && declared.has(h.oldPath));
  return {
    failures: hits.filter((h) => !isDeclared(h)).map(publicHit),
    findings: hits.filter(isDeclared).map(publicHit),
  };
}
