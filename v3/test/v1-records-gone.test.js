// RAD v1's records and docs are gone; v3's docs and the reading notes stay, with no link left dangling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const IGNORED = new Set(['.DS_Store', 'node_modules']);
const KEPT_DOCS = /^docs\/(rad-v3-[\w-]+\.md|specs\/.+|research\/.+|agentic-factory-checks\/.+|references\.md)$/;
const LINK_RE = /\]\((?!https?:|#|mailto:)([^)#\s]+)/g;
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

function filesUnder(rel) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return [];
  if (!statSync(abs).isDirectory()) return [rel];
  return readdirSync(abs).filter((n) => !IGNORED.has(n)).flatMap((n) => filesUnder(`${rel}/${n}`));
}

test('[R1][E1][E2] under .agents/ only the /rad skill copy is left, and the skill policy is gone', () => {
  assert.deepEqual(filesUnder('.agents'), ['.agents/skills/rad/SKILL.md']);
  assert.deepEqual(filesUnder('.skillevaluator'), []);
});

test('[R2][E1] docs/ holds only v3 documents, specs and the reading notes', () => {
  const docs = filesUnder('docs');
  assert.deepEqual(docs.filter((f) => !KEPT_DOCS.test(f)), []);
  for (const kept of ['docs/rad-v3-prd.md', 'docs/rad-v3-install.md', 'docs/references.md', 'docs/research/README.md',
    'docs/research/wsd-vs-rad.md', 'docs/agentic-factory-checks/README.md']) assert.ok(docs.includes(kept), `${kept} must stay`);
});

test('[R3] no document links to a file that does not exist', () => {
  const docs = ['README.md', 'AGENTS.md', 'CLAUDE.md', ...filesUnder('docs').filter((f) => f.endsWith('.md'))];
  const broken = docs.flatMap((f) => [...read(f).matchAll(LINK_RE)].map((m) => m[1])
    .filter((link) => !existsSync(join(ROOT, dirname(f), link))).map((link) => `${f}: ${link}`));
  assert.deepEqual(broken, []);
});

test('[R4] the README is right about raising a budget and no longer announces the clean-up', () => {
  const text = read('README.md').replace(/\s+/g, ' ');
  assert.match(text, /[Oo]nly a `?normal`? spec may raise/);
  assert.doesNotMatch(text, /being removed/);
  for (const notes of ['docs/research/', 'docs/agentic-factory-checks/', 'docs/references.md']) assert.ok(text.includes(notes), notes);
});

test('[R5] the reading notes say which RAD they compare with', () => {
  for (const rel of ['docs/references.md', 'docs/research/README.md']) assert.match(read(rel), /rad-v1-final/, rel);
});

test('[R6] AGENTS.md lets an agent record an approval only after a yes, and never land or push', () => {
  const bullet = read('AGENTS.md').split(/\n(?=- |#)/).find((b) => b.includes('rad-run approve'))?.replace(/\s+/g, ' ');
  assert.ok(bullet, 'no bullet about rad-run approve');
  assert.match(bullet, /only after the human has said yes to that spec/);
  assert.doesNotMatch(bullet, /never runs `rad-run approve`/);
  assert.match(bullet, /never runs `rad-run land`/);
  assert.match(bullet, /never pushes/);
});
