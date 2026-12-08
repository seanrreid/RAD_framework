import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SELF_PROTECTED_PATTERN, normalisePath, isProtected, isManifest, isCiFile, isConfigFile,
  hasWildcard, coveredBy,
} from '../src/paths.js';
import { parseSpec } from '../src/spec.js';
import { lintStructure, lintCategories } from '../src/lint-static.js';

const PLAN_PATHS_URL = new URL('../../scripts/lib/plan-paths.sh', import.meta.url);
const PATTERN_LINE_RE = /^readonly RAD_SELF_PROTECTED_PATTERN='([^']*)'$/m;

/** Extract the shell pattern; throws (never returns a default) when the line is absent. */
function extractShellPattern(shText) {
  const m = PATTERN_LINE_RE.exec(shText);
  if (!m) throw new Error('RAD_SELF_PROTECTED_PATTERN line not found in plan-paths.sh');
  return m[1];
}

test('[R5] normalisePath strips ./ and collapses redundant separators', () => {
  assert.deepEqual(normalisePath('./harness/x.js'), { ok: true, path: 'harness/x.js' });
  assert.deepEqual(normalisePath('a//b/./c'), { ok: true, path: 'a/b/c' });
  assert.deepEqual(normalisePath('v2/test/'), { ok: true, path: 'v2/test/' });
});

test('[R5] normalisePath rejects .., absolute, backslash and empty input', () => {
  for (const bad of ['v2/../harness/x.js', '../x', '/etc/passwd', 'a\\b', '', '   ', '.', './', undefined, null, 5]) {
    assert.equal(normalisePath(bad).ok, false, String(bad));
  }
});

test('[R5] isProtected: protected paths match, including via ./ prefix', () => {
  for (const p of ['harness/x.js', './harness/x.js', '.rad/config.yml', 'scripts/a.sh', '.claude/settings.json',
    '.agents/state/f/events.jsonl', 'docs/gates.yaml', 'x/matrix.yml']) {
    assert.equal(isProtected(p), true, p);
  }
  for (const p of ['v2/src/spec.js', 'docs/rad-v2-prd.md', 'myharness/x.js']) assert.equal(isProtected(p), false, p);
});

test('[R5] isProtected fails closed on rejected paths', () => {
  for (const bad of ['v2/../harness/x.js', '/etc/passwd', '', undefined]) assert.equal(isProtected(bad), true, String(bad));
});

test('[R5] isManifest recognises package manifests and lockfiles', () => {
  for (const p of ['package.json', 'v2/package.json', 'pnpm-lock.yaml', 'Cargo.lock', 'go.mod']) assert.equal(isManifest(p), true, p);
  for (const p of ['v2/src/package.js', 'docs/package.md', '']) assert.equal(isManifest(p), false, p);
});

test('[R5] isCiFile recognises CI workflow files', () => {
  for (const p of ['.github/workflows/ci.yml', '.gitlab-ci.yml', 'Jenkinsfile', '.circleci/config.yml']) assert.equal(isCiFile(p), true, p);
  for (const p of ['.github/CODEOWNERS', 'v2/src/ci.js', '']) assert.equal(isCiFile(p), false, p);
});

test('[R5] isConfigFile recognises schema and config files', () => {
  for (const p of ['.rad/config.yml', 'tsconfig.json', 'vite.config.ts', '.env.local', 'db/schema.sql', 'app.yaml', 'db/migrations/001.sql']) {
    assert.equal(isConfigFile(p), true, p);
  }
  for (const p of ['v2/src/spec.js', 'README.md', '']) assert.equal(isConfigFile(p), false, p);
});

test('[R5] hasWildcard detects glob characters', () => {
  for (const p of ['v2/**', 'a/*.js', 'a/?.js', 'a/{b,c}.js', 'a/[ab].js']) assert.equal(hasWildcard(p), true, p);
  for (const p of ['v2/src/spec.js', '', undefined]) assert.equal(hasWildcard(p), false, String(p));
});

test('[R29] coveredBy: a directory with trailing slash is covered by a glob containing it', () => {
  assert.equal(coveredBy('v2/test/', ['v2/test/**']), true);
  assert.equal(coveredBy('v2/test/a.test.js', ['v2/test/**']), true);
  assert.equal(coveredBy('v2/test/', ['v2/**']), true);
  assert.equal(coveredBy('v2/src/', ['v2/test/**']), false);
});

test('[R29] coveredBy: * does not cross directories, directory globs cover their contents', () => {
  assert.equal(coveredBy('v2/test/a.js', ['v2/test/*.js']), true);
  assert.equal(coveredBy('v2/test/sub/a.js', ['v2/test/*.js']), false);
  assert.equal(coveredBy('v2/test/sub/a.js', ['v2/test/']), true);
  assert.equal(coveredBy('v2/x.js', ['v2/**/x.js']), true);
});

test('[R29] coveredBy: empty, invalid and non-array inputs are not covered', () => {
  assert.equal(coveredBy('v2/test/a.js', []), false);
  assert.equal(coveredBy('', ['v2/**']), false);
  assert.equal(coveredBy('v2/../x', ['**']), false);
  assert.equal(coveredBy('v2/x', undefined), false);
});

test('[R5] drift: JS SELF_PROTECTED_PATTERN equals the pattern in scripts/lib/plan-paths.sh', () => {
  const sh = readFileSync(fileURLToPath(PLAN_PATHS_URL), 'utf8');
  assert.equal(SELF_PROTECTED_PATTERN, extractShellPattern(sh));
});

test('[R5] drift: extraction fails loudly when the pattern line is absent', () => {
  assert.throws(() => extractShellPattern('# no pattern here\nreadonly OTHER=1\n'), /not found/);
});

// ---- Structure and category lint (Task 2.1) ----

const VALID_SPEC = `Intent: do a thing
Non-goals: nothing else
Scope: v2/src/a.js
Frozen: v2/test/**
Assumptions: none

## Rules
R1. WHEN x THE system SHALL y.
R2. WHEN z THE system SHALL w.

## Edge cases
E1. {empty} empty input -> error (R1)
E2. {missing} missing field -> error (R1)
E3. {zero} zero items -> error (R2)
N/A {non-array}: not applicable to markdown.

## Checks
C1  [R1,E1,E2]: node --test v2/test/
C2  [R2,E3]: node --test v2/test/

## Done
All checks pass.
`;

const failureMessages = (failures) => failures.map((f) => `${f.rule}:${f.line}:${f.message}`).join('\n');
const lintText = (text) => lintStructure(parseSpec(text));
const without = (text, needle) => text.split('\n').filter((l) => !l.includes(needle)).join('\n');

test('[R3] valid spec has no structure or category failures', () => {
  assert.deepEqual(lintText(VALID_SPEC), []);
  assert.deepEqual(lintCategories(parseSpec(VALID_SPEC)), []);
});

test('[R3][E2] missing Assumptions section fails naming the section', () => {
  const failures = lintText(without(VALID_SPEC, 'Assumptions:'));
  assert.equal(failures.length, 1, failureMessages(failures));
  assert.match(failures[0].message, /missing required section: Assumptions/);
  assert.equal(failures[0].rule, 'R3');
  assert.ok(failures[0].line >= 1);
});

test('[R3][E2] each required ## section is reported when missing', () => {
  for (const name of ['Rules', 'Edge cases', 'Checks', 'Done']) {
    const text = VALID_SPEC.replace(`## ${name}`, `## Renamed ${name}`);
    assert.ok(lintText(text).some((f) => f.message === `missing required section: ${name}`), name);
  }
});

test('[R3][E3] zero rules fails', () => {
  const failures = lintText(VALID_SPEC.replace(/^R\d\..*$/gm, ''));
  assert.ok(failures.some((f) => /zero rules/.test(f.message)), failureMessages(failures));
});

test('[R3][E3] duplicate rule ID fails naming the ID and its line', () => {
  const failures = lintText(VALID_SPEC.replace('R2. WHEN z', 'R1. WHEN z'));
  const dup = failures.find((f) => /duplicate rule ID R1/.test(f.message));
  assert.ok(dup, failureMessages(failures));
  assert.equal(dup.line, VALID_SPEC.split('\n').findIndex((l) => l.startsWith('R2.')) + 1);
});

test('[R3][E3] a rule with no check fails naming the rule and its line', () => {
  const failures = lintText(VALID_SPEC.replace('C2  [R2,E3]', 'C2  [R1,E3]'));
  const f = failures.find((x) => /rule R2 has no check/.test(x.message));
  assert.ok(f, failureMessages(failures));
  assert.equal(f.line, VALID_SPEC.split('\n').findIndex((l) => l.startsWith('R2.')) + 1);
});

test('[R3][E3] a check citing a nonexistent rule fails naming the ID', () => {
  const failures = lintText(VALID_SPEC.replace('C2  [R2,E3]', 'C2  [R2,R99,E3]'));
  assert.ok(failures.some((f) => /check C2 cites unknown rule R99/.test(f.message)), failureMessages(failures));
});

test('[R3][E3] a check citing only an unknown rule cites no existing rule', () => {
  const failures = lintText(VALID_SPEC.replace('C2  [R2,E3]', 'C2  [R99]'));
  assert.ok(failures.some((f) => /check C2 cites no existing rule/.test(f.message)), failureMessages(failures));
});

test('[R3][E3] [all] is not accepted as a citation', () => {
  const failures = lintText(VALID_SPEC.replace('C2  [R2,E3]', 'C2  [all]'));
  assert.ok(failures.some((f) => /\[all\].*not accepted/.test(f.message)), failureMessages(failures));
  assert.ok(failures.some((f) => /rule R2 has no check/.test(f.message)), failureMessages(failures));
});

test('[R3][E3] a check citing an unknown edge case fails', () => {
  const failures = lintText(VALID_SPEC.replace('C2  [R2,E3]', 'C2  [R2,E77]'));
  assert.ok(failures.some((f) => /unknown edge case E77/.test(f.message)), failureMessages(failures));
});

test('[R3][E2] empty, whitespace, non-string and heading-free input yield failures, never throw', () => {
  for (const bad of ['', '   \n', undefined, null, 42, {}]) {
    const failures = lintStructure(parseSpec(bad));
    assert.ok(failures.length >= 1, String(bad));
  }
  const noSections = lintText('just some prose\nwith no structure\n');
  assert.ok(noSections.some((f) => /missing required section: Rules/.test(f.message)));
});

test('[R3] CRLF input lints the same as LF input', () => {
  assert.deepEqual(lintText(VALID_SPEC.replace(/\n/g, '\r\n')), []);
});

test('[R4][E39] each missing category fails naming the category', () => {
  for (const [category, tag] of [['empty', 'E1'], ['missing', 'E2'], ['zero', 'E3']]) {
    const failures = lintCategories(parseSpec(without(VALID_SPEC, `${tag}. {${category}}`)));
    assert.equal(failures.length, 1, `${category}: ${failureMessages(failures)}`);
    assert.match(failures[0].message, new RegExp(`\\{${category}\\}`));
    assert.equal(failures[0].rule, 'R4');
  }
  const nonArray = lintCategories(parseSpec(without(VALID_SPEC, 'N/A {non-array}')));
  assert.equal(nonArray.length, 1);
  assert.match(nonArray[0].message, /\{non-array\}/);
});

test('[R4][E39] an N/A line with a reason satisfies a category', () => {
  const text = without(VALID_SPEC, 'E3. {zero}').replace('N/A {non-array}', 'N/A {zero}: no counts here.\nN/A {non-array}');
  assert.deepEqual(lintCategories(parseSpec(text)), []);
});

test('[R4][E39] an N/A line without a reason does not satisfy a category', () => {
  const text = without(VALID_SPEC, 'E3. {zero}').replace('N/A {non-array}', 'N/A {zero}:\nN/A {non-array}');
  const failures = lintCategories(parseSpec(text));
  assert.equal(failures.length, 1, failureMessages(failures));
  assert.match(failures[0].message, /\{zero\}.*no reason/);
});

test('[R4][E39] an empty spec reports no category result of its own and never throws', () => {
  assert.deepEqual(lintCategories(parseSpec('')), []);
  assert.deepEqual(lintCategories(parseSpec(undefined)), []);
});
