// Draft prompt: write each file once at its final path, never create scratch or temporary files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PROMPT = readFileSync(fileURLToPath(new URL('../prompt/draft.md', import.meta.url)), 'utf8');

test('[R1] the prompt tells the session to write each file once, at its final path', () => {
  assert.match(PROMPT, /\bonce\b/i);
  assert.match(PROMPT, /final path/i);
});

test('[R2] the prompt forbids scratch and temporary files', () => {
  assert.match(PROMPT, /never create[^.\n]*(scratch|temporary)/i);
  assert.match(PROMPT, /scratch/i);
  assert.match(PROMPT, /temporary/i);
});

test('[R3] the prompt says why: any extra file makes the draft out-of-bounds', () => {
  assert.match(PROMPT, /out-of-bounds/i);
  assert.match(PROMPT, /extra file/i);
});

test('[R4] the existing placeholders and rules are kept', () => {
  for (const needle of ['{{idea}}', '{{spec}}', '{{template}}', 'never change an existing file', 'QUESTION:']) assert.ok(PROMPT.includes(needle), needle);
});
