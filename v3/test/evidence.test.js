// M5a the evidence builder: sections, verbatim log, findings, matrix, results, spend (M5a R1-R9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpec } from '../src/spec.js';
import { buildEvidence } from '../src/evidence.js';

const SECTIONS = ['Intent', 'Decision log', 'Findings', 'Review size', 'Trace matrix', 'Check results', 'Spend and attempts'];
const LOG = '# Decision log\n- chose the simple parser\n- ruled out a regex\n';

/** A parseable spec with the given rules, edge cases and checks. */
function specDoc({
  intent = 'Make hi appear.', scope = 'src/**',
  rules = ['R1.  WHEN it runs THE system SHALL say hi.'],
  edges = ['E1.  {empty} nothing -> usage error  (R1)'],
  checks = ['C1  [R1,E1]: node frozen/check.js'],
} = {}) {
  const header = intent === null ? [] : [`Intent: ${intent}`];
  return parseSpec([
    ...header, 'Non-goals:', '- none', `Scope: ${scope}`, 'Deletes: none', 'Frozen: frozen/**', 'Budget: default', 'Assumptions: none',
    'Credentials: none', '', '## Rules', ...rules, '', '## Edge cases', ...edges, '', '## Checks', ...checks, '', '## Done', 'ok', '',
  ].join('\n'));
}

const GATE = { checks: [{ id: 'C1', exit: 0 }], tamper: [], findings: [], reviewableLines: 305, budget: 400 };
const ATTEMPTS = [{ attempt: 1, outcome: 'completed', pass: true, reviewableLines: 305, failures: [], model: 'test-model' }];
const SPEND = { costUsd: 0.0123, tokens: { input: 5, output: 20, cacheCreation: 100, cacheRead: 50 }, durationMs: 125000 };

function build(over = {}) {
  return buildEvidence({ runId: 'run-abc123', spec: specDoc(), decisionLog: LOG, gate: GATE, attempts: ATTEMPTS, spend: SPEND, ...over });
}

/** Second-level headings and their bodies, ignoring anything inside a code fence. */
function sections(text) {
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const bar = /^(`{3,})\s*$/.exec(line);
    if (fence === null && bar) fence = bar[1].length;
    else if (fence !== null && new RegExp(`^\`{${fence},}\\s*$`).test(line)) fence = null;
    const heading = fence === null ? /^## (.+)$/.exec(line) : null;
    if (heading) out.push({ name: heading[1], body: [] });
    else if (out.length > 0) out.at(-1).body.push(line);
  }
  return out.map((s) => ({ name: s.name, body: s.body.join('\n').replace(/^\n+|\n+$/g, '') }));
}
const section = (text, name) => sections(text).find((s) => s.name === name)?.body;
const cells = (row) => row.replace(/^\|\s*|\s*\|$/g, '').split(/(?<!\\)\s*\|\s*/);
const tableRows = (body) => body.split('\n').filter((l) => l.startsWith('|')).slice(2).map(cells);

// ---- R1: structure ----

test('[R1][E5] a title naming the run, then exactly the seven sections in order', () => {
  const text = build();
  assert.ok(text.startsWith('# '), 'no first-level title');
  assert.ok(text.split('\n')[0].includes('run-abc123'));
  assert.deepEqual(sections(text).map((s) => s.name), SECTIONS);
  const before = text.slice(0, text.indexOf('\n## '));
  assert.equal(before.split('\n').filter((l) => l.trim() !== '').length, 1, 'something other than the title comes first');
});

test('[R1][E5] a decision log with headings of its own does not add or move a section', () => {
  const log = 'before\n## Findings\n## Check results\nafter\n';
  assert.deepEqual(sections(build({ decisionLog: log })).map((s) => s.name), SECTIONS);
});

// ---- R2: intent ----

test('[R2] the Intent section holds the spec\'s Intent unchanged, markdown characters and all', () => {
  const intent = 'Make `hi` appear *once*.\nSecond line, with | a pipe and _marks_.';
  const body = section(build({ spec: specDoc({ intent }) }), 'Intent');
  assert.equal(body, intent);
});

test('[R2][E2] a spec with no Intent fails the build', () => {
  assert.throws(() => build({ spec: specDoc({ intent: null }) }), /intent/i);
});

// ---- R3: the decision log ----

test('[R3] a plain log sits between two three-backtick fences, byte for byte', () => {
  const body = section(build(), 'Decision log');
  assert.equal(body, `\`\`\`\n${LOG}\n\`\`\``);
});

test('[R3][E1] an empty, whitespace-only, missing or non-string log fails the build', () => {
  for (const bad of ['', '  \n\t\n', undefined, null, 7]) {
    assert.throws(() => build({ decisionLog: bad }), /decision log/i, JSON.stringify(bad));
  }
});

test('[R3][E6] a log holding a run of five backticks gets a longer fence and stays intact', () => {
  const log = 'code:\n`````\nnot a close\n`````\nend';
  const body = section(build({ decisionLog: log }), 'Decision log');
  const fence = /^(`+)\n/.exec(body)[1];
  assert.ok(fence.length >= 6, `fence of ${fence.length}`);
  assert.equal(body, `${fence}\n${log}\n${fence}`);
});

test('[R3][E7] trailing spaces, tabs and blank lines in the log are returned byte for byte', () => {
  const log = 'a  \t\n\n b \n\n\n';
  const body = section(build({ decisionLog: log }), 'Decision log');
  const m = /^(`{3,})\n([\s\S]*)\n\1$/.exec(body);
  assert.ok(m, body);
  assert.equal(m[2], log);
});

// ---- R4: findings ----

test('[R4][E3] with no tamper and no findings the section says none', () => {
  assert.equal(section(build(), 'Findings'), 'none');
});

test('[R4][E8] a tamper entry and a declared weakening finding are both listed with their paths', () => {
  const gate = {
    ...GATE,
    tamper: [{ kind: 'modified', path: 'frozen/ok.js' }, { kind: 'added', path: 'frozen/new.js' }],
    findings: [{ signal: 'test-edited', path: 'test/a.test.js' }, { signal: 'skip-marker', path: 'test/b.test.js', line: 12 }],
  };
  const body = section(build({ gate }), 'Findings');
  for (const piece of ['modified', 'frozen/ok.js', 'added', 'frozen/new.js', 'test-edited', 'test/a.test.js', 'skip-marker', 'test/b.test.js', '12']) {
    assert.ok(body.includes(piece), `missing ${piece} in:\n${body}`);
  }
  assert.notEqual(body, 'none');
});

// ---- R5: review size ----

test('[R5][E9] the section states the reviewable lines, the cap in force and the spec\'s size', () => {
  const body = section(build(), 'Review size');
  assert.match(body, /Reviewable lines: 305/);
  assert.match(body, /Cap in force: 400/);
  assert.match(body, /Size: normal/);
  const small = section(build({ spec: specDoc({ scope: 'src/app.js' }) }), 'Review size');
  assert.match(small, /Size: small/);
});

// ---- R6: the trace matrix ----

const MULTI = () => specDoc({
  rules: ['R1.  First rule.', 'R2.  Second rule.', 'R3.  Third rule, no check.'],
  edges: ['E1.  {empty} a  (R1)', 'E2.  {zero} b  (R1)', 'E3.  {missing} c  (R2)'],
  checks: ['C1  [R1,E1]: node a.js', 'C2  [R1,E2]: node b.js', 'C3  [R2,E3]: node c.js'],
});

test('[R6][E10] one row per rule in spec order: its checks, its edge cases, and pass, FAIL or no check', () => {
  const gate = { ...GATE, checks: [{ id: 'C1', exit: 0 }, { id: 'C2', exit: 1 }, { id: 'C3', exit: 0 }] };
  const rows = tableRows(section(build({ spec: MULTI(), gate }), 'Trace matrix'));
  assert.deepEqual(rows.map((r) => r[0]), ['R1', 'R2', 'R3']);
  assert.deepEqual(rows[0], ['R1', 'First rule.', 'C1, C2', 'E1, E2', 'FAIL']);
  assert.deepEqual(rows[1], ['R2', 'Second rule.', 'C3', 'E3', 'pass']);
  assert.deepEqual(rows[2], ['R3', 'Third rule, no check.', '-', '-', 'no check']);
});

test('[R6][E10] a rule whose checks all passed is pass', () => {
  const gate = { ...GATE, checks: [{ id: 'C1', exit: 0 }, { id: 'C2', exit: 0 }, { id: 'C3', exit: 0 }] };
  const rows = tableRows(section(build({ spec: MULTI(), gate }), 'Trace matrix'));
  assert.equal(rows[0][4], 'pass');
});

test('[R6][R9][E11] pipes and line breaks in rule text are escaped and every row stays on one line', () => {
  const spec = specDoc({ rules: ['R1.  A | B\n     continues here.'], edges: ['E1.  {empty} x  (R1)'], checks: ['C1  [R1,E1]: node a.js'] });
  const body = section(build({ spec }), 'Trace matrix');
  const lines = body.split('\n').filter((l) => l.startsWith('|'));
  assert.equal(lines.length, 3, body);
  assert.ok(lines[2].includes('A \\| B'));
  assert.equal(tableRows(body)[0].length, 5);
});

test('[R6][R7][E4] a gate result whose checks or tamper is not an array fails the build, and so does no gate', () => {
  assert.throws(() => build({ gate: { ...GATE, checks: 'C1' } }), /checks/);
  assert.throws(() => build({ gate: { ...GATE, checks: {} } }), /checks/);
  assert.throws(() => build({ gate: { ...GATE, tamper: 'none' } }), /tamper/);
  assert.throws(() => build({ gate: { ...GATE, findings: 3 } }), /findings/);
  assert.throws(() => build({ gate: undefined }), /gate/);
});

// ---- R7: check results ----

test('[R7][E12] every check is listed with its command and exit code, passing or not', () => {
  const gate = { ...GATE, checks: [{ id: 'C1', exit: 0 }, { id: 'C2', exit: 1 }, { id: 'C3', exit: 0 }] };
  const rows = tableRows(section(build({ spec: MULTI(), gate }), 'Check results'));
  assert.deepEqual(rows, [['C1', 'node a.js', '0'], ['C2', 'node b.js', '1'], ['C3', 'node c.js', '0']]);
});

test('[R7][R9][E11] a command containing a pipe is escaped in one line', () => {
  const spec = specDoc({ checks: ['C1  [R1,E1]: node a.js | head -1'] });
  const body = section(build({ spec }), 'Check results');
  assert.ok(body.split('\n').filter((l) => l.startsWith('|'))[2].includes('node a.js \\| head -1'));
});

// ---- R8: spend and attempts ----

test('[R8][E13] dollars, tokens by kind, time and the attempt count are stated', () => {
  const body = section(build(), 'Spend and attempts');
  assert.match(body, /Cost: \$0\.0123/);
  assert.match(body, /Tokens: input 5, output 20, cache-write 100, cache-read 50/);
  assert.match(body, /Time: 2m05s/);
  assert.match(body, /Attempts: 1/);
});

test('[R8][E3][E13] unknown cost is unknown, zero cost is zero', () => {
  assert.match(section(build({ spend: { ...SPEND, costUsd: null } }), 'Spend and attempts'), /Cost: unknown/);
  assert.match(section(build({ spend: { ...SPEND, costUsd: 0 } }), 'Spend and attempts'), /Cost: \$0\.0000/);
});

test('[R8][E13] every attempt is listed with outcome, pass, lines, reasons and model', () => {
  const attempts = [
    { attempt: 1, outcome: 'completed', pass: false, reviewableLines: 4, failures: ['check-failed', 'decision-log'], model: 'm-1' },
    { attempt: 2, outcome: 'completed', pass: false, reviewableLines: 5, failures: ['check-failed'], model: 'm-1' },
    { attempt: 3, outcome: 'timeout', pass: false, reviewableLines: null, failures: [], model: null },
  ];
  const body = section(build({ attempts }), 'Spend and attempts');
  assert.match(body, /Attempts: 3/);
  assert.deepEqual(tableRows(body), [
    ['1', 'completed', 'no', '4', 'check-failed, decision-log', 'm-1'],
    ['2', 'completed', 'no', '5', 'check-failed', 'm-1'],
    ['3', 'timeout', 'no', '-', '-', '-'],
  ]);
});

test('[R8] a passing attempt is shown as yes', () => {
  assert.deepEqual(tableRows(section(build(), 'Spend and attempts')), [['1', 'completed', 'yes', '305', '-', 'test-model']]);
});

// ---- R9: determinism ----

test('[R9][E14] the same input gives the same text, with no clock time in it', () => {
  const a = build();
  const b = build();
  assert.equal(a, b);
  assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:/.test(a), false, 'an ISO timestamp is in the evidence');
});
