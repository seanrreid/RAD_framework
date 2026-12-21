// The v3 installer: v3/bin/rad-install --dir <target> installs the runtime and the /rad skill into another repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, makeTmp } from './helpers/gitrepo.js';

const ROOT = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const INSTALL_BIN = join(ROOT, 'v3/bin/rad-install');
const SKILL = '.claude/skills/rad/SKILL.md';
const MANIFEST = '.rad/v3/installed.json';
const RUNTIME_DIRS = ['bin', 'src', 'prompt', 'templates'];
const RUNTIME_FILES = ['gate.config.json', 'run.config.json', 'package.json'];

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Every file under `dir` (relative, forward slashes), skipping .git. */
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

/** Map of relative path -> sha256 for everything in `dir` except .git. */
const snapshot = (dir) => Object.fromEntries(walk(dir).map((rel) => [rel, sha(readFileSync(join(dir, rel)))]));

/** The runtime files v3 ships, as paths relative to the repository root of the source (v3/...). */
function sourceFiles() {
  const out = [];
  for (const d of RUNTIME_DIRS) out.push(...walk(join(ROOT, 'v3', d), join(ROOT, 'v3')));
  for (const f of RUNTIME_FILES) out.push(f);
  return out.sort();
}
const installedPaths = () => sourceFiles().map((rel) => `.rad/v3/${rel}`);

function install(args) {
  assert.ok(existsSync(INSTALL_BIN), 'v3/bin/rad-install must exist');
  const r = spawnSync(process.execPath, [INSTALL_BIN, ...args], {
    encoding: 'utf8',
    cwd: ROOT,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** A committed throwaway target repository. */
function targetRepo(t) {
  const repo = makeRepo();
  repo.write('README.md', 'target\n').commit('init');
  t.after(() => repo.cleanup());
  return repo;
}

const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'));

/** Make `rel` look like an older installed version: new content on disk and a matching manifest hash. */
function ageFile(dir, rel, content) {
  writeFileSync(join(dir, rel), content);
  const m = manifestOf(dir);
  m.files[rel] = sha(content);
  writeFileSync(join(dir, MANIFEST), JSON.stringify(m, null, 2));
}

function assertRefused(r, dir, before, pattern) {
  assert.notEqual(r.status, 0, `must refuse, got:\n${r.out}`);
  if (pattern) assert.match(r.out, pattern);
  assert.deepEqual(snapshot(dir), before, 'a refusal must change nothing');
}

// ---- R1: the runtime is copied ----

test('[R1] installs bin, src, prompt, templates and the three config files, byte for byte, and never test/', (t) => {
  const repo = targetRepo(t);
  const r = install(['--dir', repo.dir]);
  assert.equal(r.status, 0, r.out);
  const want = sourceFiles();
  assert.ok(want.length > 20, 'the source runtime should have many files');
  for (const rel of want) {
    const got = join(repo.dir, '.rad/v3', rel);
    assert.ok(existsSync(got), `${rel} must be installed`);
    assert.ok(readFileSync(got).equals(readFileSync(join(ROOT, 'v3', rel))), `${rel} must match the source`);
  }
  const installed = walk(join(repo.dir, '.rad/v3'));
  assert.ok(!installed.some((p) => p.startsWith('test/')), 'test/ must not be installed');
  assert.deepEqual(installed.filter((p) => p !== 'installed.json').sort(), want);
});

test('[R1] executable files stay executable', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const mode = statSync(join(repo.dir, '.rad/v3/bin/rad-run')).mode;
  assert.ok(mode & 0o100, 'bin/rad-run must be executable');
});

// ---- R2: the skill ----

test('[R2] writes a /rad skill that drafts with the installed rad-run', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const text = readFileSync(join(repo.dir, SKILL), 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(m, 'the skill must start with frontmatter');
  assert.match(m[1], /^name:\s*rad\s*$/m);
  assert.match(m[1], /^description:\s*\S.{20,}/m);
  const body = m[2];
  assert.ok(body.includes('$ARGUMENTS'), 'the skill must take the idea from $ARGUMENTS');
  assert.ok(!body.includes('{{args}}'));
  assert.ok(body.includes('.rad/v3/bin/rad-run draft --idea'), 'missing the draft command');
  assert.ok(body.includes('.rad/v3/bin/rad-run draft --draft'), 'missing the answer command');
  assert.ok(body.includes('--answer'));
  for (const m2 of body.matchAll(/v3\/bin\/rad-run/g)) {
    assert.equal(body.slice(m2.index - 5, m2.index), '/.rad'.slice(0, 0) + body.slice(m2.index - 5, m2.index));
    assert.ok(body.slice(Math.max(0, m2.index - 5), m2.index).endsWith('.rad/'), 'every rad-run path must point at the installed copy');
  }
  assert.ok(!/\bcd\b/.test(body), 'commands run from the repository root, never with cd');
});

test('[R2] the skill keeps the steps and rules of the /rad skill', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const body = readFileSync(join(repo.dir, SKILL), 'utf8');
  assert.match(body, /word for word/i);
  assert.match(body, /no idea|empty|not given/i);
  assert.match(body, /ask (the user |them )?for/i);
  assert.match(body, /(do not|never) (answer|guess)/i);
  assert.match(body, /(one|single) question/i);
  for (const word of ['drafted', 'out-of-bounds', 'exists', 'second-question', 'timeout', 'over-budget', 'partial', 'lint', 'uncommitted', 'maintainer']) {
    assert.ok(body.includes(word), `the skill must mention ${word}`);
  }
  const lower = body.toLowerCase();
  for (const forbidden of ['rad-run approve', 'rad-run start', 'rad-run run', 'rad-run land', 'git commit', 'git push']) {
    assert.ok(!lower.includes(forbidden), `the skill must not contain "${forbidden}"`);
  }
  assert.ok(!/(^|[^a-z])gh /.test(lower), 'the skill must not contain a gh command');
});

// ---- R3: the manifest ----

test('[R3] installed.json records the source commit and the sha256 of every installed file, skill included', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  assert.match(head, /^[0-9a-f]{40}$/);
  const m = manifestOf(repo.dir);
  assert.equal(m.sourceCommit, head);
  assert.deepEqual(Object.keys(m.files).sort(), [...installedPaths(), SKILL].sort());
  for (const [rel, hash] of Object.entries(m.files)) {
    assert.equal(hash, sha(readFileSync(join(repo.dir, rel))), `${rel} hash must match the file on disk`);
  }
});

// ---- R4: upgrade ----

test('[R4] running again replaces files that still match the manifest and refreshes the manifest', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const rel = '.rad/v3/src/git.js';
  ageFile(repo.dir, rel, '// an older version\n');
  ageFile(repo.dir, SKILL, 'an older skill\n');
  writeFileSync(join(repo.dir, '.rad/v3/notes.txt'), 'mine\n');
  const r = install(['--dir', repo.dir]);
  assert.equal(r.status, 0, r.out);
  assert.ok(readFileSync(join(repo.dir, rel)).equals(readFileSync(join(ROOT, 'v3/src/git.js'))));
  assert.match(readFileSync(join(repo.dir, SKILL), 'utf8'), /\.rad\/v3\/bin\/rad-run draft --idea/);
  assert.equal(readFileSync(join(repo.dir, '.rad/v3/notes.txt'), 'utf8'), 'mine\n', 'files the installer never wrote are left alone');
  const m = manifestOf(repo.dir);
  assert.equal(m.files[rel], sha(readFileSync(join(ROOT, 'v3/src/git.js'))));
  assert.ok(!('.rad/v3/notes.txt' in m.files));
});

test('[R4] an unmodified installed file that v3 no longer ships is removed on upgrade', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const stale = '.rad/v3/src/retired-module.js';
  writeFileSync(join(repo.dir, stale), '// retired\n');
  const m = manifestOf(repo.dir);
  m.files[stale] = sha('// retired\n');
  writeFileSync(join(repo.dir, MANIFEST), JSON.stringify(m, null, 2));
  assert.equal(install(['--dir', repo.dir]).status, 0);
  assert.ok(!existsSync(join(repo.dir, stale)), 'the retired file must be removed');
  assert.ok(!(stale in manifestOf(repo.dir).files));
});

test('[R4] running again with nothing changed succeeds and leaves the files as they were', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(snapshot(repo.dir), before);
});

// ---- R5: refusing to overwrite local work ----

test('[R5] a locally edited installed file refuses the upgrade, names the file and changes nothing', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  ageFile(repo.dir, '.rad/v3/src/git.js', '// older but unedited\n');
  writeFileSync(join(repo.dir, '.rad/v3/bin/rad-run'), '#!/usr/bin/env node\n// edited by hand\n');
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assertRefused(r, repo.dir, before, /\.rad\/v3\/bin\/rad-run/);
});

test('[R5] every edited file is named, the skill included', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  writeFileSync(join(repo.dir, SKILL), 'my own skill text\n');
  writeFileSync(join(repo.dir, '.rad/v3/gate.config.json'), '{"edited":true}\n');
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assertRefused(r, repo.dir, before, /\.claude\/skills\/rad\/SKILL\.md/);
  assert.match(r.out, /\.rad\/v3\/gate\.config\.json/);
});

test('[R5][E5] {missing} an installed file deleted locally refuses the upgrade and is named', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  rmSync(join(repo.dir, '.rad/v3/src/git.js'));
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assertRefused(r, repo.dir, before, /\.rad\/v3\/src\/git\.js/);
});

test('[R5] a skill file the installer did not write refuses a first install, names it and writes nothing', (t) => {
  const repo = targetRepo(t);
  repo.write(SKILL, 'someone else wrote this\n');
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assertRefused(r, repo.dir, before, /\.claude\/skills\/rad\/SKILL\.md/);
  assert.ok(!existsSync(join(repo.dir, '.rad/v3')), 'nothing may be installed');
});

test('[R5][E6] {missing} files already at .rad/v3 with no manifest refuse the install and are named', (t) => {
  const repo = targetRepo(t);
  repo.write('.rad/v3/bin/rad-run', 'not ours\n');
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assertRefused(r, repo.dir, before, /\.rad\/v3\/bin\/rad-run/);
  assert.ok(!existsSync(join(repo.dir, SKILL)), 'the skill must not be written');
});

// ---- R6: a manifest that cannot be trusted ----

test('[R6] a manifest that is not JSON refuses and names installed.json', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  writeFileSync(join(repo.dir, MANIFEST), 'not json {');
  const before = snapshot(repo.dir);
  assertRefused(install(['--dir', repo.dir]), repo.dir, before, /installed\.json/);
});

test('[R6][E7] {non-array} {non-object} a manifest whose files entry is an array refuses and names installed.json', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  writeFileSync(join(repo.dir, MANIFEST), JSON.stringify({ sourceCommit: 'abc', files: [] }));
  const before = snapshot(repo.dir);
  assertRefused(install(['--dir', repo.dir]), repo.dir, before, /installed\.json/);
});

// ---- R7: the target must be a git repository ----

test('[R7] a directory that is not a git repository is refused and left empty', (t) => {
  const dir = makeTmp('rad-install-nogit-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = install(['--dir', dir]);
  assertRefused(r, dir, {}, /not a git repository/i);
});

test('[R7] a subdirectory of a git repository is refused and changes nothing', (t) => {
  const repo = targetRepo(t);
  mkdirSync(join(repo.dir, 'sub'));
  const before = snapshot(repo.dir);
  assertRefused(install(['--dir', join(repo.dir, 'sub')]), repo.dir, before, /not a git repository/i);
});

test('[R7][E4] {missing} a directory that does not exist is refused and not created', () => {
  const dir = join(makeTmp('rad-install-gone-'), 'nope');
  const r = install(['--dir', dir]);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /not a git repository|does not exist/i);
  assert.ok(!existsSync(dir), 'the directory must not be created');
});

test('[R7][E3] {missing} no --dir is refused with a usage message', () => {
  const r = install([]);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /--dir/);
});

test('[R7][E2] {empty} an empty --dir is refused', () => {
  const r = install(['--dir', '']);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /--dir/);
});

test('[R7][E1] {empty} a git repository with no commits is installed into', (t) => {
  const repo = makeRepo();
  t.after(() => repo.cleanup());
  const r = install(['--dir', repo.dir]);
  assert.equal(r.status, 0, r.out);
  assert.ok(existsSync(join(repo.dir, SKILL)));
  assert.ok(existsSync(join(repo.dir, MANIFEST)));
});

// ---- R8: never the RAD repository itself ----

test('[R8] the RAD repository itself is refused and not modified', () => {
  const head = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).stdout;
  const r = install(['--dir', ROOT]);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /RAD repository/i);
  assert.ok(!existsSync(join(ROOT, MANIFEST)), 'no manifest may be written into the RAD repository');
  assert.ok(!existsSync(join(ROOT, '.rad/v3')), 'nothing may be installed into the RAD repository');
  assert.equal(spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).stdout, head);
});

// ---- R9: no side effects beyond the install ----

test('[R9] writes only the runtime, the manifest and the skill; never commits, stages or touches check-setup.json', (t) => {
  const repo = targetRepo(t);
  const setup = '{"setup":["echo keep"]}\n';
  repo.write('.rad/check-setup.json', setup);
  repo.write('.claude/skills/other/SKILL.md', 'another skill\n');
  repo.write('package.json', '{"scripts":{"postinstall":"touch ran-postinstall"}}\n');
  repo.commit('more');
  const marker = join(makeTmp('rad-install-hook-'), 'hook-ran');
  writeFileSync(join(repo.dir, '.git/hooks/post-commit'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  const state = repo.state();
  const before = snapshot(repo.dir);
  const r = install(['--dir', repo.dir]);
  assert.equal(r.status, 0, r.out);
  const after = snapshot(repo.dir);
  for (const [rel, hash] of Object.entries(before)) assert.equal(after[rel], hash, `${rel} must be untouched`);
  assert.equal(readFileSync(join(repo.dir, '.rad/check-setup.json'), 'utf8'), setup);
  const added = Object.keys(after).filter((rel) => !(rel in before)).sort();
  assert.deepEqual(added, [...installedPaths(), MANIFEST, SKILL].sort());
  const now = repo.state();
  assert.equal(now.head, state.head, 'no commit may be made');
  assert.equal(now.refs, state.refs);
  assert.equal(now.stash, state.stash);
  assert.equal(now.index, state.index, 'nothing may be staged');
  assert.ok(!existsSync(marker), 'no git hook may run');
  assert.ok(!existsSync(join(repo.dir, 'ran-postinstall')), "the target's code must not run");
});

test('[R9] a target without .rad/check-setup.json still has none afterwards', (t) => {
  const repo = targetRepo(t);
  assert.equal(install(['--dir', repo.dir]).status, 0);
  assert.ok(!existsSync(join(repo.dir, '.rad/check-setup.json')));
});
