import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSpec } from '../src/spec.js';
import { main, parseArgs } from '../src/cli.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/rad-lint', import.meta.url));

const CLEAN_SPEC = `Intent: do a thing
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

function harness(files, extra = {}) {
  const lines = { out: [], err: [], runs: 0 };
  const io = {
    read: (p) => { if (!(p in files)) throw new Error('ENOENT'); return files[p]; },
    out: (s) => lines.out.push(s),
    err: (s) => lines.err.push(s),
    runChecks: (...a) => { lines.runs++; return extra.runResult ?? []; },
  };
  return { io, lines };
}

test('[R6][E16] static failure never invokes the runner, even with --exec', () => {
  const { io, lines } = harness({ 'bad.md': '' });
  assert.equal(main(['bad.md', '--exec'], io), 1);
  assert.equal(lines.runs, 0);
  assert.ok(lines.out.length > 0);
});

test('[R6][E16] missing argument and unreadable file exit 2', () => {
  const a = harness({});
  assert.equal(main([], a.io), 2);
  assert.match(a.lines.err[0], /usage/);
  const b = harness({});
  assert.equal(main(['nope.md'], b.io), 2);
  assert.match(b.lines.err[0], /cannot read nope.md/);
});

test('[R6][E16] unknown option, bare --cwd and extra args exit 2; non-array argv is safe', () => {
  for (const argv of [['x.md', '--bogus'], ['x.md', '--cwd'], ['a.md', 'b.md']]) {
    assert.equal(main(argv, harness({ 'x.md': '' }).io), 2, argv.join(' '));
  }
  assert.equal(main(undefined, harness({}).io), 2);
  assert.ok(parseArgs(['s.md', '--exec', '--cwd', '/d']).exec);
});

test('[R6] clean spec exits 0 and, without --exec, never runs checks', () => {
  const { io, lines } = harness({ 'prd.md': CLEAN_SPEC });
  assert.equal(main(['prd.md'], io), 0);
  assert.equal(lines.runs, 0);
  assert.deepEqual(lines.out, []);
});

test('[R6] --exec on a clean spec invokes the runner with --cwd and maps its failures to exit 1', () => {
  const seen = [];
  const { io, lines } = harness({ 'prd.md': CLEAN_SPEC });
  io.runChecks = (parse, o) => { seen.push(o); return [{ line: 7, rule: 'R6', message: 'check C1 passes pre-change' }]; };
  assert.equal(main(['prd.md', '--exec', '--cwd', '/work'], io), 1);
  assert.equal(seen[0].cwd, '/work');
  assert.deepEqual(lines.out, ['prd.md:7: R6 check C1 passes pre-change']);
});

test('[R6] a throwing runner (e.g. temp dir unavailable) exits 2 with a message, not a stack trace', () => {
  const { io, lines } = harness({ 'prd.md': CLEAN_SPEC });
  io.runChecks = () => { throw new Error('ENOSPC: no space left on device'); };
  assert.equal(main(['prd.md', '--exec'], io), 2);
  assert.match(lines.err.join('\n'), /executing stage failed: ENOSPC/);
});

test('[R6] --exec with a clean runner exits 0', () => {
  const { io, lines } = harness({ 'prd.md': CLEAN_SPEC });
  assert.equal(main(['prd.md', '--exec'], io), 0);
  assert.equal(lines.runs, 1);
});

test('[R3] output format is <spec>:<line>: <rule> <message>', () => {
  const { io, lines } = harness({ 'bad.md': '' });
  main(['bad.md'], io);
  for (const l of lines.out) assert.match(l, /^bad\.md:\d+: \S+ .+/);
});

test('[R6] the bin wrapper runs end to end: exit 2 on usage, 2 on unreadable file', () => {
  assert.equal(spawnSync(BIN, [], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(BIN, ['/nonexistent/spec.md'], { encoding: 'utf8' }).status, 2);
});

test('[R6] v2/bin/rad-lint is committed mode 100755', () => {
  const out = execFileSync('git', ['ls-files', '-s', 'v2/bin/rad-lint'], { cwd: REPO, encoding: 'utf8' });
  assert.match(out, /^100755 /);
});

// --- Task 4.1: dogfood, template, tag scan -------------------------------------------------

const PRD_PATH = fileURLToPath(new URL('../../docs/rad-v2-prd.md', import.meta.url));
const TEMPLATE_PATH = fileURLToPath(new URL('../templates/spec.md', import.meta.url));
const TEST_DIR = fileURLToPath(new URL('./', import.meta.url));
const REQUIRED = ['Intent', 'Non-goals', 'Scope', 'Rules', 'Edge cases', 'Checks', 'Done', 'Assumptions'];
const REQUIRED_TAGS = ['R3', 'R4', 'R5', 'R6', 'R14', 'R29'];

const readFile = (p) => readFileSync(p, 'utf8');

function runLint(specPath) {
  return spawnSync(process.execPath, [BIN, specPath], { encoding: 'utf8' });
}

/** Tags found in `test('[R3][E3] ...')` titles; throws when the dir has no test files. */
function titleTags(files) {
  const tags = new Set();
  for (const file of files) {
    for (const m of readFile(file).matchAll(/^\s*test\(\s*['"`]((?:\[[A-Z]\d+\])+)/gm)) {
      for (const t of m[1].matchAll(/\[([A-Z]\d+)\]/g)) tags.add(t[1]);
    }
  }
  return tags;
}

function missingTags(files, required) {
  const found = titleTags(files);
  return required.filter((t) => !found.has(t));
}

function testFiles() {
  const files = readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.js')).map((f) => join(TEST_DIR, f));
  assert.ok(files.length > 0, 'no v2/test/*.test.js files found');
  return files;
}

test('[R3][R4][R5][R29] the PRD passes the static lint with exit 0', () => {
  const res = runLint(PRD_PATH);
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('[R3] a PRD copy with Assumptions removed fails (no vacuous pass)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rad-prd-'));
  try {
    const stripped = readFile(PRD_PATH).replace(/^Assumptions:.*\n/m, '');
    assert.notEqual(stripped, readFile(PRD_PATH), 'fixture did not remove the Assumptions line');
    const copy = join(dir, 'prd.md');
    writeFileSync(copy, stripped);
    const res = runLint(copy);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /R3 missing required section: Assumptions/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[R3] the starter template parses with every required section present', () => {
  const parse = parseSpec(readFile(TEMPLATE_PATH));
  assert.equal(parse.ok, true, JSON.stringify(parse.failures));
  const names = parse.sections.map((s) => s.name.toLowerCase());
  for (const name of REQUIRED) {
    const present = names.includes(name.toLowerCase()) || Boolean(parse.fields[name]);
    assert.ok(present, `template lacks required section ${name}`);
  }
  assert.ok(parse.fields.Frozen, 'template lacks Frozen:');
  assert.ok(parse.fields.Credentials, 'template lacks Credentials:');
});

test('[R29] test titles carry the R3, R4, R5, R6, R14 and R29 tags (PRD C3, C4, C5, C6, C10)', () => {
  assert.deepEqual(missingTags(testFiles(), REQUIRED_TAGS), []);
});

test('[R29] the tag scan fails on a tag-less test file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rad-tags-'));
  try {
    const bare = join(dir, 'bare.test.js');
    writeFileSync(bare, "test('no tags here', () => {});\n");
    assert.deepEqual(missingTags([bare], REQUIRED_TAGS), REQUIRED_TAGS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
