// The runtime prompt (M4b R1-R3; PRD R11): one version-controlled file that describes the runtime only,
// stays short, and is checked against a heuristic list of phrases that steer the model's process.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RUNTIME_PROMPT_PATH = fileURLToPath(new URL('../prompt/runtime.md', import.meta.url));
export const BANNED_PHRASES_PATH = fileURLToPath(new URL('../prompt/banned-phrases.json', import.meta.url));
export const MAX_WORDS = 250;

const PLACEHOLDER_RE = /\{\{(\w+)\}\}/g;
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

export function loadRuntimePrompt(path = RUNTIME_PROMPT_PATH) {
  return readFileSync(path, 'utf8');
}

/** The banned-phrase list. Throws unless it is a JSON array of non-empty strings. */
export function loadBannedPhrases(path = BANNED_PHRASES_PATH) {
  let list;
  try {
    list = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`banned phrases: cannot read ${path}: ${e.message}`);
  }
  if (!Array.isArray(list) || !list.every((p) => typeof p === 'string' && p.trim() !== '')) {
    throw new Error(`banned phrases: ${path} must be a JSON array of non-empty strings`);
  }
  return list;
}

/** The problems with a prompt: `empty`, `too-long` (with the count), and each `banned-phrase` found. */
export function checkRuntimePrompt(text, banned) {
  if (typeof text !== 'string' || text.trim() === '') return [{ kind: 'empty' }];
  const problems = [];
  const words = wordCount(text);
  if (words > MAX_WORDS) problems.push({ kind: 'too-long', words });
  for (const phrase of banned) {
    const found = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(phrase)}(?![A-Za-z0-9])`, 'i').test(text);
    if (found) problems.push({ kind: 'banned-phrase', phrase });
  }
  return problems;
}

/** Fill the `{{name}}` placeholders. Throws on a placeholder with no value, or any marker left afterwards. */
export function renderRuntimePrompt(template, values) {
  const rendered = template.replace(PLACEHOLDER_RE, (_, name) => {
    const value = values?.[name];
    if (typeof value !== 'string' || value === '') throw new Error(`runtime prompt: no value for {{${name}}}`);
    return value;
  });
  if (rendered.includes('{{')) throw new Error('runtime prompt: an unreplaced {{ marker is left after rendering');
  return rendered;
}

/** The session prompt: the runtime prompt, a blank line, then the task. */
export function composePrompt(runtime, task) {
  return `${runtime.replace(/\s+$/, '')}\n\n${task}`;
}
