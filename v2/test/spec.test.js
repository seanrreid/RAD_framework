import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSpec } from '../src/spec.js';

const PRD_URL = new URL('../../docs/rad-v2-prd.md', import.meta.url);

const MINI = [
  '# T',
  'Size: normal   # computed',
  '',
  'Intent: first line',
  'second line',
  '',
  'Non-goals:',
  '- a',
  '',
  'Scope: v2/**',
  'Frozen: v2/test/**',
  '',
  '## Rules   (what must be true)',
  'Group header',
  'R1.  WHEN x THE system SHALL',
  '     continue here',
  '     and here.',
  'R2.  second rule',
  '',
  '## Edge cases',
  'E1.  {empty} empty thing -> fail   (R1)',
  'E2.  untagged -> fail   (R2)',
  'N/A {non-array}: not json.',
  '',
  '## Checks',
  'C1  [R1,E1]:  node --test v2/test/   # trailing',
  'C2  [R2]:  false',
  '    Baseline: green because refactor',
  '',
].join('\n');

test('[R3][E2] parseSpec: empty string returns a structured failure, does not throw', () => {
  const p = parseSpec('');
  assert.equal(p.ok, false);
  assert.equal(p.failures[0].rule, 'parse');
  assert.deepEqual(p.rules, []);
});

test('[R3][E2] parseSpec: whitespace-only input is a structured failure', () => {
  assert.equal(parseSpec('  \n \n').ok, false);
});

test('[R3][E2] parseSpec: non-string input returns a structured failure', () => {
  for (const bad of [undefined, null, 42, {}, [], Buffer.from('x')]) {
    const p = parseSpec(bad);
    assert.equal(p.ok, false, String(bad));
    assert.match(p.failures[0].message, /string/);
  }
});

test('[R3][E2] parseSpec: text with no sections yields an empty parse', () => {
  const p = parseSpec('just some prose\nwith no headings\n');
  assert.equal(p.ok, true);
  assert.deepEqual(p.sections, []);
  assert.deepEqual(p.rules, []);
  assert.deepEqual(p.checks, []);
});

test('[R3][E3] parseSpec: CRLF input parses identically with the same line numbers', () => {
  const lf = parseSpec(MINI);
  const crlf = parseSpec(MINI.replace(/\n/g, '\r\n'));
  assert.deepEqual(crlf, lf);
});

test('[R3][E3] parseSpec: a rule spanning three lines keeps its continuation text and start line', () => {
  const p = parseSpec(MINI);
  const r1 = p.rules.find((r) => r.id === 'R1');
  assert.equal(r1.line, 15);
  assert.equal(r1.text, 'WHEN x THE system SHALL\ncontinue here\nand here.');
  assert.equal(p.rules.length, 2, 'group header line is ignored');
});

test('[R3][E3] parseSpec: duplicate rule IDs are retained for the linter to flag', () => {
  const p = parseSpec('## Rules\nR1.  a\nR1.  b\n');
  assert.deepEqual(p.rules.map((r) => [r.id, r.line]), [['R1', 2], ['R1', 3]]);
});

test('[R3][E3] parseSpec: header fields, comments stripped, multi-line values joined', () => {
  const p = parseSpec(MINI);
  assert.equal(p.fields.Size.value, 'normal');
  assert.equal(p.fields.Size.line, 2);
  assert.equal(p.fields.Intent.value, 'first line\nsecond line');
  assert.equal(p.fields.Scope.value, 'v2/**');
  assert.equal(p.fields.Frozen.value, 'v2/test/**');
  assert.equal(p.fields['Non-goals'].value, '- a');
});

test('[R3][E3] parseSpec: sections drop the parenthetical note and carry line numbers', () => {
  const p = parseSpec(MINI);
  assert.deepEqual(p.sections.map((s) => s.name), ['Rules', 'Edge cases', 'Checks']);
  assert.equal(p.sections[0].line, 13);
});

test('[R3][E3] parseSpec: edge-case {category} tags and N/A lines are parsed', () => {
  const p = parseSpec(MINI);
  assert.deepEqual(p.edgeCases.map((e) => [e.id, e.category]), [['E1', 'empty'], ['E2', null]]);
  assert.deepEqual(p.naLines.map((n) => [n.category, n.reason]), [['non-array', 'not json.']]);
});

test('[R3][E3] parseSpec: checks carry id, cited IDs, command, line and Baseline marker', () => {
  const p = parseSpec(MINI);
  const [c1, c2] = p.checks;
  assert.deepEqual(c1.cites, ['R1', 'E1']);
  assert.equal(c1.command, 'node --test v2/test/');
  assert.equal(c1.baseline, null);
  assert.equal(c2.line, 27);
  assert.deepEqual(c2.baseline, { reason: 'because refactor' });
});

test('[R3][E3] parseSpec: a check citing nothing parses with an empty cite list', () => {
  const p = parseSpec('## Checks\nC1  []:  true\n');
  assert.deepEqual(p.checks[0].cites, []);
});

test('[R3][E3] parseSpec: smoke parse of the real PRD', () => {
  const p = parseSpec(readFileSync(fileURLToPath(PRD_URL), 'utf8'));
  assert.equal(p.ok, true);
  assert.ok(p.rules.length >= 1);
  for (const r of p.rules) assert.match(r.id, /^R\d+$/);
  for (const e of p.edgeCases) assert.match(e.id, /^E\d+$/);
  assert.ok(p.checks.length >= 1);
  for (const c of p.checks) assert.ok(c.command.length > 0, c.id);
  assert.ok(p.fields.Scope && p.fields.Frozen);
});

test('[R3] v2/package.json declares no dependencies or devDependencies (AC#10)', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal('dependencies' in pkg, false);
  assert.equal('devDependencies' in pkg, false);
});

test('[R3] CI declares a v2-tests job that runs node --test v2/test/ with no install step (AC#10)', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = ci.split(/^  v2-tests:\n/m)[1]?.split(/^  \S.*:\n/m)[0] ?? '';
  assert.match(job, /node --test v2\/test\//);
  assert.doesNotMatch(job, /npm (ci|install)/);
});
