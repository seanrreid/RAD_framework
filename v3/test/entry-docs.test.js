// The documents people and agents read first describe RAD v3, not v1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY_DOCS = ['README.md', 'AGENTS.md', 'CLAUDE.md'];
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const lineCount = (text) => text.trimEnd().split('\n').length;

const V1_ONLY = [
  /\/?rad-(plan|adopt|research|deliver|review|design|approve|epic-decompose|insights|status)\b(?!-minutes)/, /\bharness\//, /(^|[\s`(])scripts\//m,
  /\binstall\.sh\b/, /\bGate [012]\b/, /\bwaves?\b/i, /\borchestrators?\b/i, /\.rad\/config\.yml/, /events\.jsonl/,
  /\brad (generate|approve|deliver|wrap|config)\b/, /deliver PR/i, /\bINSTALL\.md\b/, /\bUPGRADE\.md\b/, /\.agents\/(plans|logs|state|research|findings)/,
];
const NAMED_FILE_RE = /`((?:v3|docs|\.rad|\.claude|\.agents|\.github)\/[\w./-]+)`/g;
const LINK_RE = /\]\((?!https?:|#|mailto:)([^)#\s]+)(?:#[^)]*)?\)/g;
// Paths that exist only in a repository RAD is installed into.
const TARGET_ONLY = /^\.rad\/(v3(\/|$)|check-setup\.json$|review-minutes\.jsonl$)/;

test('[R1] the README names every step of a change and links to the guides', () => {
  const text = read('README.md');
  assert.match(text, /\/rad "/);
  for (const step of ['approve', 'start', 'run', 'land']) assert.match(text, new RegExp(`rad-run ${step}\\b`), step);
  assert.match(text, /rad-v1-final/);
  for (const link of ['docs/rad-v3-install.md', 'docs/rad-v3-prd.md']) assert.match(text, new RegExp(`\\]\\((\\./)?${link.replaceAll('.', '\\.')}`), link);
});

test('[R2] none of the entry docs mentions something that exists only in v1', () => {
  const found = ENTRY_DOCS.flatMap((rel) => V1_ONLY.map((re) => re.exec(read(rel))?.[0]).filter(Boolean).map((hit) => `${rel}: ${hit.trim()}`));
  assert.deepEqual(found, []);
});

test('[R3][E2] every file the entry docs link to or name exists', () => {
  const missing = ENTRY_DOCS.flatMap((rel) => {
    const text = read(rel);
    const named = [...text.matchAll(LINK_RE), ...text.matchAll(NAMED_FILE_RE)].map((m) => m[1]);
    return named.filter((p) => !TARGET_ONLY.test(p) && !existsSync(join(ROOT, p))).map((p) => `${rel}: ${p}`);
  });
  assert.deepEqual(missing, []);
});

test('[R4][E1] AGENTS.md is short, complete and has no empty section', () => {
  const text = read('AGENTS.md');
  assert.ok(lineCount(text) <= 100, `${lineCount(text)} lines`);
  assert.ok(text.includes('node --test v3/test/'), 'the test command is missing');
  for (const fact of [/\bland\b/, /\bsnapshot\b/, /\bsecrets?\b/i, /\.rad\/skills\/rad\/SKILL\.md/, /protected/i, /edge cases?/i, /swallow/i]) {
    assert.match(text, fact);
  }
  assert.doesNotMatch(text, /^[-*]\s*$|^\|[^|]*\|\s*\|$|\[describe/m, 'an empty bullet or template cell is left');
  const lines = text.split('\n');
  const empty = lines.flatMap((line, i) => {
    const level = /^(#+) /.exec(line)?.[1].length;
    if (!level) return [];
    const next = lines.slice(i + 1).find((l) => l.trim() !== '' && l.trim() !== '---');
    const nextLevel = /^(#+) /.exec(next ?? '')?.[1].length;
    return next === undefined || (nextLevel && nextLevel <= level) ? [line] : [];
  });
  assert.deepEqual(empty, []);
});

test('[R4] CLAUDE.md imports AGENTS.md and adds little', () => {
  const text = read('CLAUDE.md');
  assert.match(text, /^@AGENTS\.md$/m);
  assert.ok(lineCount(text) <= 20, `${lineCount(text)} lines`);
});

test('[R5] the v1 install and upgrade guides are gone, and the v3 guide does not mention them', () => {
  for (const rel of ['INSTALL.md', 'UPGRADE.md']) assert.equal(existsSync(join(ROOT, rel)), false, rel);
  assert.doesNotMatch(read('docs/rad-v3-install.md'), /INSTALL\.md|UPGRADE\.md|install\.sh/);
});

test('[R6] the PRD says v3/ keeps its name', () => {
  const text = read('docs/rad-v3-prd.md').replace(/\n#?\s*/g, ' ');
  assert.match(text, /`?v3\/`? keeps its name/);
  assert.doesNotMatch(text, /renamed at switchover|renames `?v3\//);
});
