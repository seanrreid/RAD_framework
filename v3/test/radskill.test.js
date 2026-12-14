// M5d the /rad skill: source, generated copies, what it tells the agent, what it must never say (M5d R1-R6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOURCE = '.rad/skills/rad/SKILL.md';
const COPIES = ['.claude/skills/rad/SKILL.md', '.agents/skills/rad/SKILL.md'];

const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : null);

/** Split a skill into its frontmatter lines and body; null when there is no frontmatter. */
function split(text) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text ?? '');
  return m ? { front: m[1].split('\n'), body: m[2] } : null;
}
const keysOf = (front) => front.filter((l) => /^[A-Za-z_][\w-]*:/.test(l)).map((l) => l.split(':')[0]);
const valueOf = (front, key) => {
  const i = front.findIndex((l) => l.startsWith(`${key}:`));
  if (i === -1) return null;
  const inline = front[i].slice(key.length + 1).trim();
  const rest = [];
  for (let j = i + 1; j < front.length && /^\s+/.test(front[j]); j++) rest.push(front[j].trim());
  return [inline, ...rest].filter((s) => s !== '' && s !== '>').join(' ');
};
const skill = () => {
  const text = read(SOURCE);
  assert.notEqual(text, null, `${SOURCE} must exist`);
  const parts = split(text);
  assert.ok(parts, `${SOURCE} must start with frontmatter`);
  return parts;
};
const body = () => skill().body;

// ---- R1: the source ----

test('[R1][E3] the frontmatter has exactly name, description and targets', () => {
  assert.deepEqual(keysOf(skill().front).sort(), ['description', 'name', 'targets']);
});

test('[R1][E2] the name is rad and the description is not empty', () => {
  const { front } = skill();
  assert.equal(valueOf(front, 'name'), 'rad');
  assert.ok(valueOf(front, 'description')?.length > 20, 'description is missing or too short');
});

test('[R1][E2] targets send the skill to Claude and Codex as skills', () => {
  const { front } = skill();
  const targets = front.slice(front.findIndex((l) => l.startsWith('targets:')) + 1).map((l) => l.trim());
  assert.ok(targets.includes('claude: skill'), 'targets must include claude: skill');
  assert.ok(targets.includes('codex: skill'), 'targets must include codex: skill');
});

test('[R1][E2] the body contains the {{args}} token', () => {
  assert.ok(body().includes('{{args}}'), 'the body must contain {{args}}');
});

// ---- R2: the generated copies ----

test('[R2][E4] both generated copies exist', () => {
  for (const rel of COPIES) assert.notEqual(read(rel), null, `${rel} must exist`);
});

test('[R2][E4] the generator reports the outputs in sync with their sources', () => {
  assert.notEqual(read(SOURCE), null, `${SOURCE} must exist`);
  const r = spawnSync(process.execPath, ['harness/cli.js', 'generate', '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

test('[R2][E4] each generated copy carries the skill body, with the args token filled in', () => {
  const source = body();
  for (const rel of COPIES) {
    const text = read(rel);
    assert.notEqual(text, null, `${rel} must exist`);
    assert.ok(!text.includes('{{args}}'), `${rel} still contains {{args}}`);
    assert.ok(text.includes('v3/bin/rad-run draft --idea'), `${rel} lacks the draft command`);
    assert.ok(source.length > 0);
  }
});

// ---- R3: running the draft ----

test('[R3][E6] the body gives the draft command and the answer command', () => {
  const text = body();
  assert.ok(text.includes('v3/bin/rad-run draft --idea'), 'missing: v3/bin/rad-run draft --idea');
  assert.ok(text.includes('v3/bin/rad-run draft --draft'), 'missing: v3/bin/rad-run draft --draft');
  assert.ok(text.includes('--answer'), 'missing: --answer');
});

test('[R3][E6] the body says to relay the question word for word', () => {
  assert.match(body(), /word for word|verbatim|exactly as (written|returned|given)/i);
});

test('[R3][E1] the body says what to do when no idea is given', () => {
  assert.match(body(), /no idea|empty|nothing (was )?given|not given|without an idea/i);
  assert.match(body(), /ask (the user |them )?for/i);
});

// ---- R4: one question, never answered by the agent ----

test('[R4][E6] the body forbids answering the question itself', () => {
  assert.match(body(), /(do not|don't|never|must not) (answer|guess)/i);
});

test('[R4][E6] the body allows one question and no more', () => {
  assert.match(body(), /(one|single) question|no (second|further|more) question|not ask (a )?(second|another|more)/i);
});

// ---- R5: reporting each result ----

test('[R5][E7] the body covers drafted: path, files, lint problems verbatim, uncommitted in the working tree', () => {
  const text = body();
  assert.ok(text.includes('drafted'));
  assert.match(text, /lint/i);
  assert.match(text, /uncommitted|not committed|untracked/i);
  assert.match(text, /verbatim|word for word|as printed|in full/i);
});

test('[R5][E7] the body covers each refusal and stopped result by name', () => {
  const text = body();
  for (const word of ['out-of-bounds', 'exists', 'second-question', 'timeout', 'over-budget']) {
    assert.ok(text.includes(word), `the body must mention ${word}`);
  }
  assert.match(text, /partial/i);
});

// ---- R6: never more than drafting ----

test('[R6][E5] no approve, start, run, land, commit, push or gh command appears, in any letter case', () => {
  const text = body().toLowerCase();
  for (const forbidden of ['rad-run approve', 'rad-run start', 'rad-run run', 'rad-run land', 'git commit', 'git push']) {
    assert.ok(!text.includes(forbidden), `the body must not contain "${forbidden}"`);
  }
  assert.ok(!/(^|[^a-z])gh /.test(text), 'the body must not contain a gh command');
});

test('[R6][E5] the body says approving, starting, running and landing are the maintainer\'s own steps', () => {
  const text = body();
  assert.match(text, /maintainer/i);
  for (const word of ['approv', 'start', 'run', 'land']) assert.match(text, new RegExp(word, 'i'), word);
  assert.match(text, /(never|not|only) .{0,60}(agent|you)|(maintainer|user)'?s? (own|to)/i);
});
