// Spec lint: an existing test file in Scope must be declared under Edits-tests; the draft prompt says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { specText } from './helpers/spec.js';

const BIN = fileURLToPath(new URL('../bin/rad-lint', import.meta.url));
const PROMPT = readFileSync(fileURLToPath(new URL('../prompt/draft.md', import.meta.url)), 'utf8');

// Lints `spec` from inside a throwaway repo directory holding `files` (the repo root is the cwd).
function lint(files, spec) {
  const dir = mkdtempSync(join(tmpdir(), 'rad-edits-test-'));
  try {
    for (const f of files) {
      const full = join(dir, f);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, f.endsWith('/') ? '' : '// existing\n');
    }
    const specPath = join(dir, 'the-spec.md');
    writeFileSync(specPath, spec);
    const r = spawnSync(process.execPath, [BIN, specPath], { cwd: dir, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const TEST_FILE = 'src/widget.test.js';

test('[R1] an existing test file in Scope that is not under Edits-tests fails the lint, naming the file', () => {
  const r = lint([TEST_FILE], specText({ scope: `src/widget.js, ${TEST_FILE}`, editsTests: 'none' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /src\/widget\.test\.js/);
  assert.match(r.out, /Edits-tests/);
});

test('[R1][E1] {empty} an empty Edits-tests list still fails', () => {
  const r = lint([TEST_FILE], specText({ scope: TEST_FILE, editsTests: '' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /src\/widget\.test\.js/);
});

test('[R1][E2] {missing} no Edits-tests line at all still fails', () => {
  const r = lint([TEST_FILE], specText({ scope: TEST_FILE }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /src\/widget\.test\.js/);
});

test('[R1] a test file under a test directory is covered by testPaths too', () => {
  const r = lint(['pkg/test/helper.js'], specText({ scope: 'pkg/test/helper.js' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /pkg\/test\/helper\.js/);
});

test('[R1] every undeclared existing test file is named', () => {
  const r = lint(['a.test.js', 'b.test.js'], specText({ scope: 'a.test.js, b.test.js', editsTests: 'a.test.js' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /b\.test\.js/);
});

test('[R2] an existing test file listed under Edits-tests passes', () => {
  const r = lint([TEST_FILE], specText({ scope: TEST_FILE, editsTests: TEST_FILE }));
  assert.equal(r.status, 0, r.out);
});

test('[R2] a test file that does not exist yet needs no declaration', () => {
  const r = lint([], specText({ scope: 'src/new-thing.test.js' }));
  assert.equal(r.status, 0, r.out);
});

test('[R2] an existing test file in both Scope and Frozen fails only as an overlap, not as undeclared', () => {
  const r = lint([TEST_FILE], specText({ scope: TEST_FILE, frozen: `frozen/**, ${TEST_FILE}` }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /both Scope and Frozen/);
  assert.doesNotMatch(r.out, /not listed under Edits-tests/);
});

test('[R2] an existing file that testPaths do not cover needs no declaration', () => {
  const r = lint(['src/widget.js'], specText({ scope: 'src/widget.js' }));
  assert.equal(r.status, 0, r.out);
});

test('[R2][E3] {zero} a Scope with no test files passes', () => {
  const r = lint(['src/a.js', 'src/b.js'], specText({ scope: 'src/a.js, src/b.js' }));
  assert.equal(r.status, 0, r.out);
});

test('[R2][E4] {non-array} a directory or glob in Scope is not an existing file and passes', () => {
  const r = lint(['test/keep.txt'], specText({ scope: 'test/, src/**' }));
  assert.equal(r.status, 0, r.out);
});

test('[R3] the draft prompt tells the session to list existing test files in Scope under Edits-tests', () => {
  assert.match(PROMPT, /Edits-tests/);
  assert.match(PROMPT, /existing test file/i);
  assert.match(PROMPT, /Scope/);
});

test('[R3][E1] the draft prompt keeps its placeholders', () => {
  for (const needle of ['{{idea}}', '{{spec}}', '{{template}}', 'QUESTION:']) assert.ok(PROMPT.includes(needle), needle);
});
