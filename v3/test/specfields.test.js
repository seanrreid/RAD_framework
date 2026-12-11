// M2 spec fields: `Review budget:` and `Edits-tests:` (M2 R1-R3; PRD R5, R33, R35).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSpec } from '../src/spec.js';
import { lintStatic, computeSize } from '../src/lint-static.js';
import { specText } from './helpers/spec.js';
import { TEST_CONFIG } from './helpers/gate.js';

const SMALL = { scope: 'src/a.js' }; // one explicit, unprotected file: computes `small`
const lint = (opts) => lintStatic(parseSpec(specText(opts)), { config: TEST_CONFIG });
const about = (failures, re) => failures.filter((f) => re.test(f.message));

test('[R1][E6] the parser exposes Review budget and Edits-tests and leaves neighbouring fields intact', () => {
  const p = parseSpec(specText({ reviewBudget: '300', editsTests: 'src/a.test.js, src/b.test.js' }));
  assert.equal(p.fields['Review budget'].value, '300');
  assert.deepEqual(p.fields['Edits-tests'].value.split(',').map((s) => s.trim()), ['src/a.test.js', 'src/b.test.js']);
  assert.equal(p.fields.Budget.value, 'default', 'Budget must not absorb the Review budget line');
  assert.equal(p.fields.Assumptions.value, 'none', 'Edits-tests must not absorb the next header');
});

test('[R1] a spec without the new headers parses exactly as before', () => {
  const p = parseSpec(specText());
  assert.equal(p.fields['Review budget'], undefined);
  assert.equal(p.fields['Edits-tests'], undefined);
  assert.equal(p.fields.Budget.value, 'default');
});

test('[R1] the starter template declares both new headers and still parses', () => {
  const text = readFileSync(new URL('../templates/spec.md', import.meta.url), 'utf8');
  const p = parseSpec(text);
  assert.ok(p.fields['Review budget'], 'template should show a Review budget: line');
  assert.ok(p.fields['Edits-tests'], 'template should show an Edits-tests: line');
  assert.equal(p.fields.Budget.value.includes('Review budget'), false);
});

test('[R2] absent, `default`, and an in-range integer all lint clean', () => {
  assert.deepEqual(about(lint({}), /review budget/i), []);
  assert.deepEqual(about(lint({ reviewBudget: 'default' }), /review budget/i), []);
  assert.deepEqual(about(lint({ reviewBudget: '250' }), /review budget/i), []);
});

test('[R2][E1] a Review budget line with an empty value fails lint', () => {
  assert.ok(about(lint({ reviewBudget: '' }), /review budget/i).length >= 1);
});

test('[R2][E2] zero, negative, fractional and non-numeric Review budgets fail lint', () => {
  for (const bad of ['0', '-5', '12.5', '400 lines', 'lots', '1e3']) {
    assert.ok(about(lint({ reviewBudget: bad }), /review budget/i).length >= 1, `"${bad}" should fail`);
  }
});

test('[R2][E3] a normal spec may reach the hard cap but not pass it', () => {
  assert.deepEqual(about(lint({ reviewBudget: '1000' }), /review budget/i), []);
  assert.ok(about(lint({ reviewBudget: '1001' }), /review budget/i).length >= 1);
});

test('[R2][E3] a small spec may lower its budget but not raise it above the small default', () => {
  assert.equal(computeSize(parseSpec(specText(SMALL))).size, 'small');
  assert.deepEqual(about(lint({ ...SMALL, reviewBudget: '50' }), /review budget/i), []);
  assert.deepEqual(about(lint({ ...SMALL, reviewBudget: '100' }), /review budget/i), []);
  assert.ok(about(lint({ ...SMALL, reviewBudget: '101' }), /review budget/i).length >= 1);
});

test('[R3][E4] a non-empty Edits-tests forces size normal and a declared small then fails lint', () => {
  const plain = computeSize(parseSpec(specText(SMALL)));
  assert.equal(plain.size, 'small');
  const edits = computeSize(parseSpec(specText({ ...SMALL, editsTests: 'src/a.test.js' })));
  assert.equal(edits.size, 'normal');
  assert.ok(edits.reasons.some((r) => /edits-tests/i.test(r)), edits.reasons.join('; '));
  assert.ok(about(lint({ ...SMALL, editsTests: 'src/a.test.js', size: 'small' }), /size/i).length >= 1);
  assert.deepEqual(about(lint({ ...SMALL, size: 'small' }), /size/i), []);
});

test('[R3][E4] `Edits-tests: none` is an empty list and does not force normal', () => {
  assert.equal(computeSize(parseSpec(specText({ ...SMALL, editsTests: 'none' }))).size, 'small');
});

test('[R3][E5] Edits-tests paths that do not normalise fail lint', () => {
  for (const bad of ['../x.test.js', '/etc/x.test.js', 'a\\b.test.js']) {
    assert.ok(about(lint({ editsTests: bad }), /edits-tests/i).length >= 1, `"${bad}" should fail`);
  }
  assert.deepEqual(about(lint({ editsTests: 'src/a.test.js' }), /edits-tests/i), []);
});
