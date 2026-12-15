import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpec } from '../src/spec.js';
import { lintCategories } from '../src/lint-static.js';

const specWith = (edgeLines) => `Intent: do a thing
Non-goals: nothing else
Scope: v3/src/a.js
Frozen: v3/test/**
Assumptions: none

## Rules
R1. WHEN x THE system SHALL y.

## Edge cases
${edgeLines.join('\n')}

## Checks
C1  [R1,E1]: node --test v3/test/

## Done
All checks pass.
`;

const categoriesReported = (edgeLines) => lintCategories(parseSpec(specWith(edgeLines)))
  .map((f) => /\{([\w-]+)\}/.exec(f.message)[1])
  .sort();

test('[R1][E4] {missing} {non-array} on one line counts for both categories', () => {
  assert.deepEqual(categoriesReported([
    'E1. {missing} {non-array} no field, or a string -> error (R1)',
    'N/A {empty}: nothing to empty.',
    'N/A {zero}: nothing to count.',
  ]), []);
});

test('[R1][E3] three tags on one line count for all three categories', () => {
  assert.deepEqual(categoriesReported([
    'E1. {empty} {zero} {missing} nothing there -> error (R1)',
    'N/A {non-array}: not applicable.',
  ]), []);
});

test('[R1][E3] a second tag is not tied to the first tag', () => {
  assert.deepEqual(categoriesReported([
    'E1. {zero} {non-array} count of 0 or a scalar -> error (R1)',
    'N/A {empty}: nothing to empty.',
    'N/A {missing}: nothing to miss.',
  ]), []);
});

test('[R1][E2] categories absent from every tag on the line are still reported', () => {
  assert.deepEqual(categoriesReported([
    'E1. {empty} {zero} no items -> error (R1)',
  ]), ['missing', 'non-array']);
});

test('[R1][E1] an edge case with no tag counts for no category', () => {
  assert.deepEqual(categoriesReported([
    'E1. no tag at all -> error (R1)',
  ]), ['empty', 'missing', 'non-array', 'zero']);
});

test('[R1][E1] a tag-like word later in the text does not count', () => {
  assert.deepEqual(categoriesReported([
    'E1. {empty} input of {zero} items -> error (R1)',
    'N/A {missing}: not applicable.',
    'N/A {non-array}: not applicable.',
  ]), ['zero']);
});
