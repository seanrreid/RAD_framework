// rad-install builds the installed /rad skill from the repository's own skill source (.rad/skills/rad/SKILL.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, makeTmp } from './helpers/gitrepo.js';

const ROOT = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const SOURCE = '.rad/skills/rad/SKILL.md';
const SKILL = '.claude/skills/rad/SKILL.md';
const MANIFEST = '.rad/v3/installed.json';
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const DESCRIPTION = 'Alpha beta gamma delta epsilon zeta eta theta.';
const SRC = `---
name: rad
description: >
  Alpha beta gamma delta
  epsilon zeta eta theta.
targets:
  claude: skill
  codex: skill
---

# UNIQUE-SOURCE-HEADING

Idea: {{args}}

Run \`v3/bin/rad-run draft --idea "x"\`.
Then "v3/bin/rad-run draft --draft <id>" and (v3/bin/rad-install --dir t).
Already installed: .rad/v3/bin/rad-run stays single.
Other paths stay: v3/src/install.js and v3/binary/x.
`;

/** The body of a skill source, without its frontmatter or the blank lines after it. */
const bodyOf = (text) => /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(text)[1].replace(/^\s+/, '');
/** What the installed body must be for a source body. */
const rewrite = (body) => body.replaceAll('{{args}}', '$ARGUMENTS').replace(/(?<!\.rad\/)v3\/bin\//g, '.rad/v3/bin/');

/** Every file under `dir` (relative), skipping .git. */
function walk(dir, base = dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out.push(relative(base, full).split('\\').join('/'));
  }
  return out;
}
const snapshot = (dir) => Object.fromEntries(walk(dir).map((rel) => [rel, sha(readFileSync(join(dir, rel)))]));

/** A committed copy of the v3 runtime (without its tests) whose skill source is `skillText`; null leaves the source out. */
function fakeSource(t, skillText) {
  const dir = makeTmp('rad-skill-src-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const v3 = join(ROOT, 'v3');
  cpSync(v3, join(dir, 'v3'), { recursive: true, filter: (s) => !/^test(\/|$)/.test(relative(v3, s).split('\\').join('/')) });
  if (skillText !== null) {
    mkdirSync(join(dir, '.rad/skills/rad'), { recursive: true });
    writeFileSync(join(dir, SOURCE), skillText);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, env: GIT_ENV, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@test.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'c');
  return dir;
}

function installFrom(sourceDir, targetDir) {
  const r = spawnSync(process.execPath, [join(sourceDir, 'v3/bin/rad-install'), '--dir', targetDir], { encoding: 'utf8', cwd: ROOT, env: GIT_ENV });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function target(t) {
  const repo = makeRepo();
  repo.write('README.md', 'target\n').commit('init');
  t.after(() => repo.cleanup());
  return repo;
}

/** Split an installed skill into frontmatter lines and body (a leading generated-comment line is dropped). */
function parts(text) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(m, 'the installed skill must start with frontmatter');
  return { front: m[1].split('\n'), body: m[2].replace(/^\s*<!--[^\n]*-->\n/, '').replace(/^\s+/, '') };
}

// ---- R1: the installed skill is built from the repository's skill source ----

test('[R1] the installed skill carries the source body, not a copy embedded in the installer', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  const r = installFrom(src, repo.dir);
  assert.equal(r.status, 0, r.out);
  const { body } = parts(readFileSync(join(repo.dir, SKILL), 'utf8'));
  assert.ok(body.includes('UNIQUE-SOURCE-HEADING'), 'the body must come from the source skill');
  assert.equal(body.trimEnd(), rewrite(bodyOf(SRC)).trimEnd());
});

test('[R1] installing from this repository yields its real skill source, rewritten', (t) => {
  const repo = target(t);
  const r = installFrom(ROOT, repo.dir);
  assert.equal(r.status, 0, r.out);
  const realBody = bodyOf(readFileSync(join(ROOT, SOURCE), 'utf8'));
  assert.equal(parts(readFileSync(join(repo.dir, SKILL), 'utf8')).body.trimEnd(), rewrite(realBody).trimEnd());
});

// ---- R2: every v3/bin/ path points at the installed copy ----

test('[R2] every v3/bin/ path becomes .rad/v3/bin/, once, and nothing else is rewritten', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  assert.equal(installFrom(src, repo.dir).status, 0);
  const text = readFileSync(join(repo.dir, SKILL), 'utf8');
  assert.ok(text.includes('`.rad/v3/bin/rad-run draft --idea "x"`'));
  assert.ok(text.includes('".rad/v3/bin/rad-run draft --draft <id>"'));
  assert.ok(text.includes('(.rad/v3/bin/rad-install --dir t)'));
  assert.ok(text.includes('Already installed: .rad/v3/bin/rad-run stays single.'), 'an already-prefixed path must not be prefixed again');
  assert.ok(!text.includes('.rad/.rad/'));
  assert.ok(text.includes('v3/src/install.js and v3/binary/x.'), 'other paths must be left alone');
  for (const m of text.matchAll(/v3\/bin\//g)) {
    assert.ok(text.slice(Math.max(0, m.index - 5), m.index) === '.rad/', 'every v3/bin/ must follow .rad/');
  }
});

test('[R2][E5] {zero} a source with no v3/bin/ path installs with its body unchanged apart from the args token', (t) => {
  const plain = SRC.split('\n').filter((l) => !l.includes('v3/bin/')).join('\n').replace('UNIQUE-SOURCE-HEADING', 'ZERO-PATHS-HEADING');
  const src = fakeSource(t, plain);
  const repo = target(t);
  const r = installFrom(src, repo.dir);
  assert.equal(r.status, 0, r.out);
  const { body } = parts(readFileSync(join(repo.dir, SKILL), 'utf8'));
  assert.ok(body.includes('ZERO-PATHS-HEADING'));
  assert.ok(!body.includes('v3/bin/'));
  assert.equal(body.trimEnd(), bodyOf(plain).replace('{{args}}', '$ARGUMENTS').trimEnd());
});

// ---- R3: the installed file is a Claude skill ----

test('[R3] frontmatter keeps name and the single-line description, drops targets, and {{args}} becomes $ARGUMENTS', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  assert.equal(installFrom(src, repo.dir).status, 0);
  const { front, body } = parts(readFileSync(join(repo.dir, SKILL), 'utf8'));
  assert.ok(front.includes('name: rad'));
  const d = front.find((l) => l.startsWith('description:'));
  assert.ok(d, 'description must be on one line');
  assert.equal(d.slice('description:'.length).trim().replace(/^"(.*)"$/, '$1'), DESCRIPTION);
  assert.ok(!front.some((l) => /^targets:/.test(l) || /^\s+(claude|codex):/.test(l)), 'the targets block must not be installed');
  assert.ok(front.filter((l) => /^\S/.test(l)).every((l) => /^(name|description):/.test(l)), 'only name and description remain');
  assert.ok(body.includes('Idea: $ARGUMENTS'));
  assert.ok(!body.includes('{{args}}'));
});

// ---- R4: a missing source fails the install and changes nothing ----

test('[R4][E1] {missing} no source skill: the install fails, names the source and writes nothing', (t) => {
  const src = fakeSource(t, null);
  const repo = target(t);
  const before = snapshot(repo.dir);
  const r = installFrom(src, repo.dir);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /\.rad\/skills\/rad\/SKILL\.md/);
  assert.deepEqual(snapshot(repo.dir), before);
  assert.ok(!existsSync(join(repo.dir, '.rad/v3')) && !existsSync(join(repo.dir, SKILL)));
});

test('[R4][E2] {missing} the source path is a directory, not a file: the install fails and writes nothing', (t) => {
  const src = fakeSource(t, null);
  mkdirSync(join(src, SOURCE), { recursive: true });
  const repo = target(t);
  const before = snapshot(repo.dir);
  const r = installFrom(src, repo.dir);
  assert.notEqual(r.status, 0, r.out);
  assert.deepEqual(snapshot(repo.dir), before);
});

test('[R4][E3] {empty} an empty source skill: the install fails and writes nothing', (t) => {
  const src = fakeSource(t, '');
  const repo = target(t);
  const before = snapshot(repo.dir);
  const r = installFrom(src, repo.dir);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /\.rad\/skills\/rad\/SKILL\.md/);
  assert.deepEqual(snapshot(repo.dir), before);
});

test('[R4][E4] {missing} the source disappears after a good install: an upgrade fails and changes nothing', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  assert.equal(installFrom(src, repo.dir).status, 0);
  rmSync(join(src, SOURCE));
  const before = snapshot(repo.dir);
  const r = installFrom(src, repo.dir);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /\.rad\/skills\/rad\/SKILL\.md/);
  assert.deepEqual(snapshot(repo.dir), before);
});

// ---- R5: manifest and upgrade follow the built skill ----

test('[R5] the manifest hash is that of the built skill, and an upgrade picks up a changed source', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  assert.equal(installFrom(src, repo.dir).status, 0);
  const m1 = JSON.parse(readFileSync(join(repo.dir, MANIFEST), 'utf8'));
  assert.equal(m1.files[SKILL], sha(readFileSync(join(repo.dir, SKILL))));
  writeFileSync(join(src, SOURCE), SRC.replace('UNIQUE-SOURCE-HEADING', 'SECOND-VERSION-HEADING'));
  const r = installFrom(src, repo.dir);
  assert.equal(r.status, 0, r.out);
  const text = readFileSync(join(repo.dir, SKILL), 'utf8');
  assert.ok(text.includes('SECOND-VERSION-HEADING') && !text.includes('UNIQUE-SOURCE-HEADING'));
  assert.equal(JSON.parse(readFileSync(join(repo.dir, MANIFEST), 'utf8')).files[SKILL], sha(readFileSync(join(repo.dir, SKILL))));
});

test('[R5] installing twice from a source with a distinct body changes nothing the second time', (t) => {
  const src = fakeSource(t, SRC);
  const repo = target(t);
  assert.equal(installFrom(src, repo.dir).status, 0);
  assert.ok(readFileSync(join(repo.dir, SKILL), 'utf8').includes('UNIQUE-SOURCE-HEADING'));
  const before = snapshot(repo.dir);
  assert.equal(installFrom(src, repo.dir).status, 0);
  assert.deepEqual(snapshot(repo.dir), before);
});
