import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SELF_PROTECTED_PATTERN, normalisePath, isProtected, isManifest, isCiFile, isConfigFile,
  hasWildcard, coveredBy,
} from '../src/paths.js';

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
