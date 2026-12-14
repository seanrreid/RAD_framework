// M3 spec fingerprint (M3 R1, R2; PRD R7, R28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers/gitrepo.js';
import { specFingerprint } from '../src/fingerprint.js';

const SPEC = 'spec.md';

/** A complete spec text assembled from pieces, so each test varies one piece. */
function spec(o = {}) {
  const {
    intent = 'fixture intent', nonGoals = '- none', assumptions = 'none', size = 'normal',
    scope = 'src/**', deletes = 'none', frozen = 'frozen/**', budget = 'default', reviewBudget = '400',
    editsTests = 'none', credentials = 'none',
    rules = ['R1.  WHEN it runs THE system SHALL behave.', 'R2.  THE system SHALL be tidy.'],
    edges = ['E1.  {empty} empty input -> usage error  (R1)', 'E2.  {missing} missing -> named  (R1)',
      'E3.  {zero} zero -> no-op  (R1)', 'E4.  {non-array} string for list -> rejected  (R1)'],
    checks = ['C1  [R1,E1]: node frozen/a.js', 'C2  [R2]: node frozen/b.js'],
    comment = '',
  } = o;
  return [
    `Intent: ${intent}`, 'Non-goals:', nonGoals, `Scope: ${scope}`, `Deletes: ${deletes}`, `Frozen: ${frozen}`,
    `Budget: ${budget}`, `Review budget: ${reviewBudget}`, `Edits-tests: ${editsTests}`, `Size: ${size}${comment}`,
    `Assumptions: ${assumptions}`, `Credentials: ${credentials}`, '',
    '## Rules', ...rules, '', '## Edge cases', ...edges, '', '## Checks', ...checks, '', '## Done', 'ok', '',
  ].join('\n');
}

function repoWith(text = spec()) {
  const repo = makeRepo();
  repo.write('frozen/a.js', 'a\n').write('frozen/b.js', 'b\n').write('src/x.js', 'x\n').write(SPEC, text);
  repo.commit('base');
  return repo;
}

/** Commit `text` as the spec on top of the repo and return its fingerprint. */
function fingerprintOf(repo, text) {
  repo.write(SPEC, text);
  const sha = repo.commit('variant');
  return specFingerprint(repo.dir, sha, SPEC);
}

test('[R1] the fingerprint is a stable 64-character SHA-256 hex digest', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const a = specFingerprint(repo.dir, 'HEAD', SPEC);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(specFingerprint(repo.dir, 'HEAD', SPEC), a);
});

test('[R1] a spec missing at the commit, or an unknown commit, throws', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  assert.throws(() => specFingerprint(repo.dir, 'HEAD', 'nope.md'));
  assert.throws(() => specFingerprint(repo.dir, 'deadbeef', SPEC));
});

test('[R1][E3] Frozen matching no tracked file still gives a stable fingerprint', (t) => {
  const repo = repoWith(spec({ frozen: 'nothing/**' }));
  t.after(repo.cleanup);
  const a = specFingerprint(repo.dir, 'HEAD', SPEC);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(specFingerprint(repo.dir, 'HEAD', SPEC), a);
});

test('[R1][E9] uncommitted edits to the spec or a Frozen file do not change the fingerprint', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const before = specFingerprint(repo.dir, 'HEAD', SPEC);
  repo.write(SPEC, spec({ scope: 'src/**, extra/**' })).write('frozen/a.js', 'changed\n').write('frozen/new.js', 'n\n');
  assert.equal(specFingerprint(repo.dir, 'HEAD', SPEC), before);
});

test('[R1] the fingerprint is read from the named commit, not from HEAD', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const first = repo.git('rev-parse', 'HEAD');
  const a = specFingerprint(repo.dir, first, SPEC);
  fingerprintOf(repo, spec({ scope: 'src/**, extra/**' }));
  assert.equal(specFingerprint(repo.dir, first, SPEC), a);
});

test('[R2][E5] Intent, Non-goals, Assumptions, Size, comments and whitespace do not change it', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const base = specFingerprint(repo.dir, 'HEAD', SPEC);
  const variants = {
    intent: spec({ intent: 'a completely different intent' }),
    nonGoals: spec({ nonGoals: '- something else entirely' }),
    assumptions: spec({ assumptions: 'a new assumption' }),
    size: spec({ size: 'small' }),
    comment: spec({ comment: '   # a trailing comment' }),
    trailingSpace: spec().replace('SHALL behave.', 'SHALL behave.   '),
    blankLines: `\n\n${spec().replace('## Rules', '\n\n## Rules')}\n\n`,
    crlf: spec().replace(/\n/g, '\r\n'),
  };
  for (const [name, text] of Object.entries(variants)) {
    assert.equal(fingerprintOf(repo, text), base, `${name} changed the fingerprint`);
  }
});

test('[R2][E6] reordering rules, edge cases, checks, Scope or Frozen entries does not change it', (t) => {
  const repo = repoWith(spec({ scope: 'src/a.js, src/b.js', frozen: 'frozen/**, more/**' }));
  t.after(repo.cleanup);
  const base = specFingerprint(repo.dir, 'HEAD', SPEC);
  const reordered = spec({
    scope: 'src/b.js, src/a.js',
    frozen: 'more/**, frozen/**',
    rules: ['R2.  THE system SHALL be tidy.', 'R1.  WHEN it runs THE system SHALL behave.'],
    edges: ['E4.  {non-array} string for list -> rejected  (R1)', 'E3.  {zero} zero -> no-op  (R1)',
      'E2.  {missing} missing -> named  (R1)', 'E1.  {empty} empty input -> usage error  (R1)'],
    checks: ['C2  [R2]: node frozen/b.js', 'C1  [R1,E1]: node frozen/a.js'],
  });
  assert.equal(fingerprintOf(repo, reordered), base);
});

test('[R2][E7] a changed rule, edge case, check or approved header field changes it', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const base = specFingerprint(repo.dir, 'HEAD', SPEC);
  const variants = {
    rewordedRule: spec({ rules: ['R1.  WHEN it runs THE system SHALL misbehave.', 'R2.  THE system SHALL be tidy.'] }),
    renamedRule: spec({ rules: ['R1.  WHEN it runs THE system SHALL behave.', 'R3.  THE system SHALL be tidy.'] }),
    removedRule: spec({ rules: ['R1.  WHEN it runs THE system SHALL behave.'] }),
    addedRule: spec({ rules: ['R1.  WHEN it runs THE system SHALL behave.', 'R2.  THE system SHALL be tidy.', 'R3.  X.'] }),
    editedEdge: spec({ edges: ['E1.  {empty} empty input -> a different outcome  (R1)', 'E2.  {missing} missing -> named  (R1)',
      'E3.  {zero} zero -> no-op  (R1)', 'E4.  {non-array} string for list -> rejected  (R1)'] }),
    addedCheck: spec({ checks: ['C1  [R1,E1]: node frozen/a.js', 'C2  [R2]: node frozen/b.js', 'C3  [R2]: node frozen/b.js'] }),
    editedCheck: spec({ checks: ['C1  [R1,E1]: node frozen/a.js --flag', 'C2  [R2]: node frozen/b.js'] }),
    baselineMark: spec({ checks: ['C1  [R1,E1]: node frozen/a.js', '     Baseline: green because it characterises', 'C2  [R2]: node frozen/b.js'] }),
    scope: spec({ scope: 'src/**, other/**' }),
    deletes: spec({ deletes: 'src/x.js' }),
    credentials: spec({ credentials: 'NPM_TOKEN (read-only registry)' }),
    budget: spec({ budget: '5m, $2' }),
    reviewBudget: spec({ reviewBudget: '300' }),
    editsTests: spec({ editsTests: 'src/x.js' }),
    frozen: spec({ frozen: 'frozen/**, extra/**' }),
  };
  const seen = new Map();
  for (const [name, text] of Object.entries(variants)) {
    const fp = fingerprintOf(repo, text);
    assert.notEqual(fp, base, `${name} did not change the fingerprint`);
    assert.equal(seen.get(fp), undefined, `${name} collides with ${seen.get(fp)}`);
    seen.set(fp, name);
  }
});

test('[R2][E8] editing, adding or deleting a Frozen file changes it; a file outside Frozen does not', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const base = specFingerprint(repo.dir, 'HEAD', SPEC);

  repo.write('src/x.js', 'unrelated edit\n');
  assert.equal(specFingerprint(repo.dir, repo.commit('outside'), SPEC), base);

  repo.write('frozen/a.js', 'edited\n');
  const edited = specFingerprint(repo.dir, repo.commit('edit'), SPEC);
  assert.notEqual(edited, base);

  repo.write('frozen/c.js', 'new\n');
  const added = specFingerprint(repo.dir, repo.commit('add'), SPEC);
  assert.notEqual(added, edited);

  repo.remove('frozen/b.js');
  const deleted = specFingerprint(repo.dir, repo.commit('delete'), SPEC);
  assert.notEqual(deleted, added);
});

test('[R2] the same Frozen content at a different path changes it', (t) => {
  const repo = repoWith();
  t.after(repo.cleanup);
  const base = specFingerprint(repo.dir, 'HEAD', SPEC);
  repo.rename('frozen/a.js', 'frozen/renamed.js');
  assert.notEqual(specFingerprint(repo.dir, repo.commit('rename'), SPEC), base);
});
