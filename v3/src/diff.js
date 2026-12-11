// Parsers for `git diff -z` output between two objects. Nothing here touches a working tree.

import { git } from './git.js';

const NUMSTAT_RE = /^(\S+)\t(\S+)\t([\s\S]*)$/;

/**
 * Changed files as {status, path, oldPath?}. With `renames: false` a rename is a delete plus an add,
 * which is what scope and deletion checks want.
 */
export function nameStatus(repo, base, tip, { renames = true } = {}) {
  const out = git(repo, ['diff', '--name-status', '-z', renames ? '-M' : '--no-renames', base, tip]);
  const tokens = out.split('\0');
  const entries = [];
  for (let i = 0; i < tokens.length && tokens[i] !== '';) {
    const kind = tokens[i++][0];
    if (kind === 'R' || kind === 'C') {
      const oldPath = tokens[i++];
      entries.push({ status: kind, oldPath, path: tokens[i++] });
    } else {
      entries.push({ status: kind, path: tokens[i++] });
    }
  }
  return entries;
}

/** Added/deleted counts per changed file, keyed by the new path. Binary files have `binary: true`. */
export function numstat(repo, base, tip) {
  const tokens = git(repo, ['diff', '--numstat', '-z', '-M', base, tip]).split('\0');
  const stats = new Map();
  for (let i = 0; i < tokens.length && tokens[i] !== '';) {
    const m = NUMSTAT_RE.exec(tokens[i++]);
    if (!m) continue;
    let path = m[3];
    if (path === '') {
      i++; // old path of a rename
      path = tokens[i++];
    }
    const binary = m[1] === '-';
    stats.set(path, { path, binary, added: binary ? 0 : Number(m[1]), deleted: binary ? 0 : Number(m[2]) });
  }
  return stats;
}

const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Every added line between two objects as {path, line, text}; removed lines are ignored. */
export function addedLines(repo, base, tip) {
  const out = git(repo, ['diff', '--no-color', '--no-ext-diff', '--unified=0', '-M', base, tip]);
  const added = [];
  let path = null;
  let inHeader = false;
  let line = 0;
  for (const text of out.split('\n')) {
    if (text.startsWith('diff --git ')) { inHeader = true; path = null; continue; }
    if (inHeader && text.startsWith('+++ ')) {
      path = text.startsWith('+++ b/') ? text.slice(6).replace(/\t$/, '') : null;
      continue;
    }
    const hunk = HUNK_RE.exec(text);
    if (hunk) { inHeader = false; line = Number(hunk[1]); continue; }
    if (!inHeader && path && text.startsWith('+')) added.push({ path, line: line++, text: text.slice(1) });
  }
  return added;
}
