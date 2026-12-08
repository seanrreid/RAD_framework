import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
