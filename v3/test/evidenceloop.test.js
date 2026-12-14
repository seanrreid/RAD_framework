// M5a evidence written by the loop on delivery (M5a R10, R11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { init, assistant, result } from './helpers/launchrepo.js';
import { attempt, loopRepo, ofType, readReport, GOOD, WRONG } from './helpers/loopfix.js';

const evidenceOf = (L) => readFileSync(join(L.dir(), 'evidence.md'), 'utf8');
const headings = (text) => {
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const bar = /^(`{3,})\s*$/.exec(line);
    if (fence === null && bar) fence = bar[1].length;
    else if (fence !== null && new RegExp(`^\`{${fence},}\\s*$`).test(line)) fence = null;
    else if (fence === null && /^## /.test(line)) out.push(line.slice(3));
  }
  return out;
};
const SECTIONS = ['Intent', 'Decision log', 'Findings', 'Review size', 'Trace matrix', 'Check results', 'Spend and attempts'];

test('[R10][E15] a delivered run leaves evidence.md with the seven sections, the run id and the model\'s own log', (t) => {
  const L = loopRepo([attempt({ log: 'I chose the Write tool.\nRuled out sed.' })]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  assert.ok(existsSync(join(L.dir(), 'evidence.md')));
  const text = evidenceOf(L);
  assert.deepEqual(headings(text), SECTIONS);
  assert.ok(text.split('\n')[0].includes(L.runId));
  assert.ok(text.includes('I chose the Write tool.\nRuled out sed.'));
  assert.match(text, /Reviewable lines: 4/);
  assert.match(text, /Cap in force: 400/);
});

test('[R10][E15] the matrix of a delivered run shows the rule passing, and the check results show exit 0', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  L.loop();
  const text = evidenceOf(L);
  assert.match(text, /\| R1 \|[^\n]*\| C1 \|[^\n]*\| pass \|/);
  assert.match(text, /\| C1 \| node frozen\/check\.js \| 0 \|/);
});

test('[R10] report.json names the evidence file for a delivered run', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  L.loop();
  assert.equal(readReport(L).evidence, join(L.dir(), 'evidence.md'));
});

test('[R10][E17] the evidence file exists before the run-end event is appended', (t) => {
  const L = loopRepo([attempt()]);
  t.after(L.cleanup);
  L.loop();
  const end = ofType(L, 'run-end')[0];
  assert.ok(statSync(join(L.dir(), 'evidence.md')).mtimeMs <= Date.parse(end.at) + 2, 'evidence was written after run-end');
});

test('[R10][E16] runs that do not deliver leave no evidence file and no evidence entry in the report', (t) => {
  const stopped = {
    blocked: { steps: [{ print: [init()] }, { sleep: 300 }, { rad: ['blocked', 'stuck'] }, { sleep: 60000 }] },
    'retries-exhausted': attempt({ write: WRONG() }),
  };
  for (const [name, scenario] of Object.entries(stopped)) {
    const L = loopRepo([scenario, scenario, scenario], name === 'retries-exhausted' ? { config: { retries: 0 } } : {});
    t.after(L.cleanup);
    assert.equal(L.loop().status, 1, name);
    assert.equal(existsSync(join(L.dir(), 'evidence.md')), false, name);
    assert.equal(readReport(L).evidence ?? null, null, name);
  }
});

test('[R10][E16] a no-progress stop and a session error also leave no evidence file', (t) => {
  const A = loopRepo([attempt({ write: WRONG(1) }), attempt({ write: {} })]);
  t.after(A.cleanup);
  A.loop();
  assert.equal(ofType(A, 'run-end')[0].result, 'no-progress');
  assert.equal(existsSync(join(A.dir(), 'evidence.md')), false);
  const B = loopRepo([{ steps: [{ print: [init(), assistant(), result({ is_error: true, result: 'boom' })] }, { exit: 1 }] }]);
  t.after(B.cleanup);
  B.loop();
  assert.equal(existsSync(join(B.dir(), 'evidence.md')), false);
});

test('[R10][R6][R7][R8][E18] a run that failed once and passed on the retry shows both attempts, and the passing attempt\'s results', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt({ write: GOOD })]);
  t.after(L.cleanup);
  assert.equal(L.loop().status, 0);
  const text = evidenceOf(L);
  assert.match(text, /Attempts: 2/);
  assert.match(text, /\| 1 \| completed \| no \| [^\n]*check-failed[^\n]*\| test-model \|/);
  assert.match(text, /\| 2 \| completed \| yes \|/);
  assert.match(text, /\| R1 \|[^\n]*\| pass \|/);
  assert.match(text, /\| C1 \| node frozen\/check\.js \| 0 \|/);
});

test('[R11][E19] each attempt in the report carries the model, null when no session ran', (t) => {
  const L = loopRepo([attempt({ write: WRONG() }), attempt({ write: GOOD })]);
  t.after(L.cleanup);
  L.loop();
  assert.deepEqual(readReport(L).attempts.map((a) => a.model), ['test-model', 'test-model']);
  const N = loopRepo([{ steps: [{ exit: 3 }] }]);
  t.after(N.cleanup);
  N.loop();
  assert.equal(readReport(N).attempts[0].model, null);
});
