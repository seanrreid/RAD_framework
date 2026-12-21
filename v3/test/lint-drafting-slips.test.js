// Spec lint: a check command that changes directory fails; a path in both Scope and Frozen fails;
// the draft prompt names both rules; specs already in docs/specs are unaffected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { specText } from './helpers/spec.js';

const BIN = fileURLToPath(new URL('../bin/rad-lint', import.meta.url));
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PROMPT = readFileSync(fileURLToPath(new URL('../prompt/draft.md', import.meta.url)), 'utf8');

function lintFile(specPath, cwd) {
  const r = spawnSync(process.execPath, [BIN, specPath], { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function lint(spec) {
  const dir = mkdtempSync(join(tmpdir(), 'rad-slips-'));
  try {
    const specPath = join(dir, 'the-spec.md');
    writeFileSync(specPath, spec);
    return lintFile(specPath, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CD_MESSAGE = /repository root/i;
const OVERLAP_MESSAGE = /both Scope and Frozen/i;

test('[R1] a check command that starts with cd fails, saying checks run from the repository root', () => {
  const r = lint(specText({ checks: ['cd v3 && node --test test/x.test.js'] }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, CD_MESSAGE);
});

test('[R1] a bare cd step fails', () => {
  const r = lint(specText({ checks: ['cd frozen'] }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, CD_MESSAGE);
});

test('[R1] a cd step later in the command fails, after &&, ||, ; or a pipe or inside a subshell', () => {
  for (const command of [
    'node frozen/ok.js && cd frozen && node frozen/ok.js',
    'node frozen/ok.js || cd frozen',
    'node frozen/ok.js; cd frozen',
    'node frozen/ok.js | cd frozen',
    '(cd frozen && node frozen/ok.js)',
  ]) {
    const r = lint(specText({ checks: [command] }));
    assert.equal(r.status, 1, `${command}\n${r.out}`);
    assert.match(r.out, CD_MESSAGE, command);
  }
});

test('[R1][E3] {zero} a command with no cd step passes, even when cd is only part of a word or an argument', () => {
  for (const command of ['node frozen/ok.js', 'node frozen/abcd.js', 'node frozen/ok.js cd', 'node frozen/cd-tool.js']) {
    const r = lint(specText({ checks: [command] }));
    assert.doesNotMatch(r.out, CD_MESSAGE, command);
    assert.equal(r.status, 0, `${command}\n${r.out}`);
  }
});

test('[R2] a path listed in both Scope and Frozen fails, naming the path', () => {
  const r = lint(specText({ scope: 'src/a.js, src/b.js', frozen: 'frozen/**, src/b.js' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /src\/b\.js/);
  assert.match(r.out, OVERLAP_MESSAGE);
});

test('[R2] a Scope file covered by a Frozen glob fails, naming the path', () => {
  const r = lint(specText({ scope: 'frozen/helper.js', frozen: 'frozen/**' }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /frozen\/helper\.js/);
  assert.match(r.out, OVERLAP_MESSAGE);
});

test('[R2][E2] {missing} a Scope file absent from Frozen passes', () => {
  const r = lint(specText({ scope: 'src/a.js', frozen: 'frozen/**' }));
  assert.doesNotMatch(r.out, OVERLAP_MESSAGE);
  assert.equal(r.status, 0, r.out);
});

test('[R2] a Frozen path inside a wider Scope glob is not an overlap', () => {
  // frozen/** covers the helper's default check, so only the overlap rule decides the result.
  const r = lint(specText({ scope: 'src/**', frozen: 'frozen/**, src/test/**' }));
  assert.doesNotMatch(r.out, OVERLAP_MESSAGE);
  assert.equal(r.status, 0, r.out);
});

test('[R2][E1] {empty} an empty Frozen list reports no overlap', () => {
  const r = lint(specText({ scope: 'src/a.js', frozen: 'none' }));
  assert.doesNotMatch(r.out, OVERLAP_MESSAGE);
});

test('[R3] specs already in docs/specs trigger neither new message', () => {
  const dir = join(ROOT, 'docs', 'specs');
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'make-two-drafting-slips-fail-the.md');
  } catch {
    names = [];
  }
  for (const name of names) {
    const r = lintFile(join(dir, name), ROOT);
    assert.doesNotMatch(r.out, CD_MESSAGE, name);
    assert.doesNotMatch(r.out, OVERLAP_MESSAGE, name);
  }
});

test('[R4] the draft prompt tells the session checks run from the repository root with no cd', () => {
  assert.match(PROMPT, /repository root/i);
  assert.match(PROMPT, /\bcd\b/);
});

test('[R4] the draft prompt tells the session a path cannot be in both Scope and Frozen', () => {
  assert.match(PROMPT, /both Scope and Frozen/i);
});

test('[R4][E3] the draft prompt keeps its placeholders', () => {
  for (const needle of ['{{idea}}', '{{spec}}', '{{template}}', 'QUESTION:']) assert.ok(PROMPT.includes(needle), needle);
});
