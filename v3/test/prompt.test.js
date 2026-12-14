// M4b runtime prompt: size, banned phrases, rendering and composition (M4b R1, R2, R3; PRD R11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTmp } from './helpers/gitrepo.js';
import {
  loadRuntimePrompt, loadBannedPhrases, checkRuntimePrompt, renderRuntimePrompt, composePrompt,
  RUNTIME_PROMPT_PATH, BANNED_PHRASES_PATH,
} from '../src/prompt.js';

const words = (text) => text.split(/\s+/).filter(Boolean).length;
const nWords = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
const VALUES = { spec: '/runs/r1/work/spec.md', decisionLog: '/runs/r1/decision-log.md', rad: '/opt/rad/bin/rad' };

function jsonFile(value) {
  const path = join(makeTmp('rad-m4b-banned-'), 'banned.json');
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}

// ---- R1: size and banned phrases ----

test('[R1][E5] a prompt of exactly 250 words passes; 251 reports too-long with the count', () => {
  assert.deepEqual(checkRuntimePrompt(nWords(250), []), []);
  assert.deepEqual(checkRuntimePrompt(nWords(251), []), [{ kind: 'too-long', words: 251 }]);
  assert.deepEqual(checkRuntimePrompt(`${nWords(249)}\n\n  \t`, []), []);
});

test('[R1][E3] an empty or whitespace-only prompt reports a problem', () => {
  for (const text of ['', '   \n\t ']) {
    const problems = checkRuntimePrompt(text, []);
    assert.equal(problems.length, 1, JSON.stringify(text));
    assert.equal(problems[0].kind, 'empty');
  }
});

test('[R1][E6] a banned phrase is found whatever its letter case, and each is reported once', () => {
  const banned = ['sub-agent', 'think step by step'];
  const problems = checkRuntimePrompt('Please Think STEP By Step and spawn a SUB-AGENT, then another sub-agent.', banned);
  assert.deepEqual(problems.map((p) => p.kind).sort(), ['banned-phrase', 'banned-phrase']);
  assert.deepEqual(problems.map((p) => p.phrase).sort(), ['sub-agent', 'think step by step']);
});

test('[R1] a prompt with no banned phrase and a sane length has no problems; both kinds can be reported together', () => {
  assert.deepEqual(checkRuntimePrompt('You have four tools and a spec.', ['wave']), []);
  const both = checkRuntimePrompt(`${nWords(260)} wave`, ['wave']);
  assert.deepEqual(both.map((p) => p.kind).sort(), ['banned-phrase', 'too-long']);
});

test('[R1][E4] the banned list must be a JSON array of non-empty strings', () => {
  assert.deepEqual(loadBannedPhrases(jsonFile(['a', 'b c'])), ['a', 'b c']);
  for (const bad of [{ a: 1 }, 'wave', ['ok', 7], ['ok', ''], ['ok', '  '], null, 5, '{ not json']) {
    assert.throws(() => loadBannedPhrases(jsonFile(bad)), /banned/i, `accepted ${JSON.stringify(bad)}`);
  }
  assert.throws(() => loadBannedPhrases('/nonexistent/banned.json'), /banned/i);
});

test('[R1][E7] the shipped prompt is one file under 250 words and passes the shipped banned list', () => {
  const banned = loadBannedPhrases();
  assert.ok(banned.length > 0, 'the shipped banned list is empty');
  const text = loadRuntimePrompt();
  assert.ok(words(text) <= 250, `${words(text)} words`);
  assert.deepEqual(checkRuntimePrompt(text, banned), []);
  assert.ok(RUNTIME_PROMPT_PATH.endsWith('v3/prompt/runtime.md'));
  assert.ok(BANNED_PHRASES_PATH.endsWith('v3/prompt/banned-phrases.json'));
});

// ---- R2: placeholders and rendering ----

test('[R2][E7] the shipped prompt has the three placeholders and, rendered, names what the session needs', () => {
  const template = loadRuntimePrompt();
  for (const p of ['{{spec}}', '{{decisionLog}}', '{{rad}}']) assert.ok(template.includes(p), `missing ${p}`);
  const text = renderRuntimePrompt(template, VALUES);
  for (const tool of ['Bash', 'Read', 'Edit', 'Write']) assert.ok(text.includes(tool), `no mention of ${tool}`);
  assert.ok(text.includes(VALUES.spec));
  assert.ok(text.includes(VALUES.decisionLog));
  assert.ok(text.includes(`${VALUES.rad} meter`));
  assert.ok(text.includes(`${VALUES.rad} blocked`));
  assert.equal(text.includes('{{'), false);
});

test('[R2] the rendered prompt still fits the word limit and the banned list', () => {
  const text = renderRuntimePrompt(loadRuntimePrompt(), VALUES);
  assert.deepEqual(checkRuntimePrompt(text, loadBannedPhrases()), []);
});

test('[R2] rendering replaces every occurrence of a placeholder', () => {
  const text = renderRuntimePrompt('{{spec}} and {{spec}} then {{decisionLog}} {{rad}}', VALUES);
  assert.equal(text, `${VALUES.spec} and ${VALUES.spec} then ${VALUES.decisionLog} ${VALUES.rad}`);
});

test('[R2][E8] an unknown placeholder, a missing value, or a leftover marker fails rendering', () => {
  assert.throws(() => renderRuntimePrompt('hello {{nope}} {{spec}} {{decisionLog}} {{rad}}', VALUES), /nope/);
  assert.throws(() => renderRuntimePrompt('{{spec}} {{decisionLog}} {{rad}}', { spec: 'a', decisionLog: 'b' }), /rad/);
  assert.throws(() => renderRuntimePrompt('{{spec}} {{decisionLog}} {{rad}}', { ...VALUES, rad: '{{leftover}}' }), /\{\{/);
  assert.throws(() => renderRuntimePrompt('{{spec}} {{decisionLog}} {{rad}}', { ...VALUES, spec: '' }), /spec/);
});

// ---- R3: composition ----

test('[R3][E9] the session prompt is the runtime prompt, a blank line, then the task text', () => {
  assert.equal(composePrompt('RUNTIME', 'task text'), 'RUNTIME\n\ntask text');
  assert.equal(composePrompt('RUNTIME\n', 'task text'), 'RUNTIME\n\ntask text');
  assert.equal(composePrompt('RUNTIME\n\n\n', 'task\nsecond line'), 'RUNTIME\n\ntask\nsecond line');
});
