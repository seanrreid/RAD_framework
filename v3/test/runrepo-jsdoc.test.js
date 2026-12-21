// In helpers/runrepo.js each JSDoc block must sit directly above the function it documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('./helpers/runrepo.js', import.meta.url));
const src = readFileSync(FILE, 'utf8');
const L = src.split('\n');

/** The comment text immediately above the line starting with `decl`, or null when none. */
function blockAbove(decl) {
  const i = L.findIndex((l) => l.startsWith(decl));
  assert.ok(i > 0, `${decl} not found`);
  let j = i - 1;
  if (!L[j].trim().endsWith('*/') && !L[j].trim().startsWith('//')) return { i, text: null };
  const end = j;
  if (L[j].trim().endsWith('*/')) {
    while (j >= 0 && !L[j].trim().startsWith('/**') && !L[j].trim().startsWith('/*')) j--;
  } else {
    while (j > 0 && L[j - 1].trim().startsWith('//')) j--;
  }
  return { i, text: L.slice(j, end + 1).join('\n') };
}

test('runCli has the rad-run JSDoc directly above it', () => {
  const { text } = blockAbove('export function runCli');
  assert.ok(text && text.startsWith('/**'), 'runCli needs a JSDoc block');
  assert.match(text, /Run `v3\/bin\/rad-run` in `cwd`/);
  assert.match(text, /TMPDIR is a private dir/);
});

test('inheritedEnv has its own JSDoc block, not a line comment', () => {
  const { text } = blockAbove('function inheritedEnv');
  assert.ok(text && text.startsWith('/**'), 'inheritedEnv needs a JSDoc block');
  assert.match(text, /RAD_RUN_DIR/);
  assert.doesNotMatch(text, /rad-run` in `cwd`/);
});

test('the runCli JSDoc appears exactly once and no line comment sits above inheritedEnv', () => {
  assert.equal(src.split('Run `v3/bin/rad-run` in `cwd`').length - 1, 1);
  const i = L.findIndex((l) => l.startsWith('function inheritedEnv'));
  assert.ok(!L[i - 1].trim().startsWith('//'));
});

test('exports and behaviour are unchanged', async () => {
  const m = await import('./helpers/runrepo.js');
  for (const k of ['RUN_BIN', 'SPEC', 'RED_CHECK', 'GREEN_CHECK', 'runCli', 'runRepo']) assert.ok(k in m, k);
  assert.equal(typeof m.runCli, 'function');
  assert.equal(m.inheritedEnv, undefined);
});
