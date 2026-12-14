// M4c-1b: the runtime prompt tells the session to write its decision log with Bash (M4c-1b R1-R3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntimePrompt, loadBannedPhrases, checkRuntimePrompt, renderRuntimePrompt } from '../src/prompt.js';

const VALUES = {
  spec: '/Users/someone/.rad-v3/runs/some-repo-0123456789ab/run-0123abcd/work/docs/rad-v3-example-spec-name.md',
  decisionLog: '/Users/someone/.rad-v3/runs/some-repo-0123456789ab/run-0123abcd/decision-log.md',
  rad: '/Users/someone/Repos/RAD_framework/v3/bin/rad',
};
const words = (text) => text.split(/\s+/).filter(Boolean).length;
const sentences = (text) => text.replace(/\n+/g, ' ').split(/(?<=[.!?])\s+/);
const rendered = () => renderRuntimePrompt(loadRuntimePrompt(), VALUES);

/** The sentence that holds the log path, and the one after it. */
function logPassage() {
  const all = sentences(rendered());
  const at = all.findIndex((s) => s.includes(VALUES.decisionLog));
  assert.ok(at >= 0, 'no sentence names the decision log path');
  return `${all[at]} ${all[at + 1] ?? ''}`;
}

// ---- R1: write the log with Bash, and why ----

test('[R1][E2] the log path and the word Bash appear in the same passage, as an instruction to write', () => {
  const passage = logPassage();
  assert.match(passage, /\bBash\b/, passage);
  assert.match(passage, /\bwrite\b/i, passage);
});

test('[R1][E3] the reason is given: the file tools reach the workspace only', () => {
  const passage = logPassage();
  assert.match(passage, /file tools|Write and Edit|Write tool/i, passage);
  assert.match(passage, /workspace/i, passage);
});

test('[R1][E1] the destination comes from the placeholder, never a hard-coded path', () => {
  const template = loadRuntimePrompt();
  assert.ok(template.includes('{{decisionLog}}'));
  assert.equal(/decision-log\.md|\.rad-v3|\/Users\//.test(template), false, 'the template hard-codes a path');
  assert.throws(() => renderRuntimePrompt(template, { spec: VALUES.spec, rad: VALUES.rad }), /decisionLog/);
});

// ---- R2: the one exception ----

test('[R2][E4] nothing outside the workspace is the session\'s to change, except the decision log', () => {
  const rule = sentences(rendered()).find((s) => /outside/i.test(s) && /workspace/i.test(s));
  assert.ok(rule, 'the prompt no longer says what is outside the workspace');
  assert.match(rule, /decision log/i, rule);
  assert.match(rule, /except|other than|only/i, rule);
});

// ---- R3: the limits still hold ----

test('[R3][E5] with the new text and long real paths the prompt is still at most 250 words', () => {
  assert.ok(words(loadRuntimePrompt()) <= 250, `template ${words(loadRuntimePrompt())} words`);
  assert.ok(words(rendered()) <= 250, `rendered ${words(rendered())} words`);
});

test('[R3] no banned phrase, all three placeholders, and everything the session needs is named', () => {
  const template = loadRuntimePrompt();
  assert.deepEqual(checkRuntimePrompt(template, loadBannedPhrases()), []);
  for (const p of ['{{spec}}', '{{decisionLog}}', '{{rad}}']) assert.ok(template.includes(p), `missing ${p}`);
  const text = rendered();
  for (const piece of ['Bash', 'Read', 'Edit', 'Write', VALUES.spec, `${VALUES.rad} meter`, `${VALUES.rad} blocked`, VALUES.decisionLog]) {
    assert.ok(text.includes(piece), `the rendered prompt does not name ${piece}`);
  }
});
