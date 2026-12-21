// claudePath may start with ~/ and expands to the home directory like runsRoot; still fail closed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRunConfig, loadDraftConfig, DEFAULT_RUN_CONFIG_PATH } from '../src/run-config.js';

const BASE = {
  model: 'test-model',
  ceilings: { small: { usd: 2, minutes: 10 }, normal: { usd: 10, minutes: 90 }, hardCap: { usd: 30, minutes: 180 } },
  timeOnly: false,
  runsRoot: '/tmp/rad-claudepath-tilde-unused-runs-root',
  retries: 2,
  queueCap: 2,
  draft: { usd: 2, minutes: 15 },
};

const tmp = (prefix) => realpathSync(mkdtempSync(join(tmpdir(), prefix)));

/** A fake home directory holding an executable at .local/bin/claude. */
function fakeHome() {
  const home = tmp('rad-claudepath-home-');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  const exe = join(home, '.local', 'bin', 'claude');
  writeFileSync(exe, '#!/bin/sh\nexit 0\n');
  chmodSync(exe, 0o755);
  return { home, exe };
}

function writeConfig(claudePath, { omit = false } = {}) {
  const path = join(tmp('rad-claudepath-cfg-'), 'run.config.json');
  const config = omit ? { ...BASE } : { claudePath, ...BASE };
  writeFileSync(path, JSON.stringify(config));
  return path;
}

/** Run fn with HOME pointing at `home`, then restore it. */
function withHome(home, fn) {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.HOME;
    else process.env.HOME = saved;
  }
}

const LOADERS = { loadRunConfig, loadDraftConfig };

test('[R1] a claudePath starting with ~/ is returned expanded to the home directory by both loaders', () => {
  const { home, exe } = fakeHome();
  const path = writeConfig('~/.local/bin/claude');
  for (const [name, load] of Object.entries(LOADERS)) {
    assert.equal(withHome(home, () => load(path).claudePath), exe, name);
  }
});

test('[R1] an absolute claudePath is returned unchanged', () => {
  const { exe } = fakeHome();
  const path = writeConfig(exe);
  for (const [name, load] of Object.entries(LOADERS)) assert.equal(load(path).claudePath, exe, name);
});

test('[R2][E1] {empty} an empty claudePath, or ~/ alone (the home directory itself), is refused naming claudePath', () => {
  const { home } = fakeHome();
  // positive control: the same home with a real executable is accepted
  assert.equal(withHome(home, () => loadRunConfig(writeConfig('~/.local/bin/claude')).claudePath.endsWith('claude')), true);
  for (const bad of ['', '~/']) {
    for (const [name, load] of Object.entries(LOADERS)) {
      assert.throws(() => withHome(home, () => load(writeConfig(bad))), /claudePath/, `${name} accepted ${JSON.stringify(bad)}`);
    }
  }
});

test('[R2][E2] {missing} a claudePath key that is absent, or a ~/ path with no file behind it, is refused naming claudePath', () => {
  const { home } = fakeHome();
  assert.equal(withHome(home, () => loadRunConfig(writeConfig('~/.local/bin/claude')).claudePath.endsWith('claude')), true);
  for (const [name, load] of Object.entries(LOADERS)) {
    assert.throws(() => withHome(home, () => load(writeConfig(undefined, { omit: true }))), /claudePath/, `${name} absent key`);
    assert.throws(() => withHome(home, () => load(writeConfig('~/.local/bin/no-such-claude'))), /claudePath/, `${name} missing file`);
  }
});

test('[R2][E3] a ~/ path that expands to a directory or to a non-executable file is refused naming claudePath', () => {
  const { home } = fakeHome();
  assert.equal(withHome(home, () => loadRunConfig(writeConfig('~/.local/bin/claude')).claudePath.endsWith('claude')), true);
  mkdirSync(join(home, '.local', 'bin', 'adir'));
  const plain = join(home, '.local', 'bin', 'plain');
  writeFileSync(plain, 'x');
  chmodSync(plain, 0o644);
  for (const [name, load] of Object.entries(LOADERS)) {
    for (const bad of ['~/.local/bin/adir', '~/.local/bin/plain']) {
      assert.throws(() => withHome(home, () => load(writeConfig(bad))), /claudePath/, `${name} accepted ${bad}`);
    }
  }
});

test('[R2][E4] {non-array} a claudePath that is an array or another non-string is refused naming claudePath', () => {
  const { home } = fakeHome();
  assert.equal(withHome(home, () => loadRunConfig(writeConfig('~/.local/bin/claude')).claudePath.endsWith('claude')), true);
  for (const bad of [['~/.local/bin/claude'], { path: '~/.local/bin/claude' }, 7, null]) {
    for (const [name, load] of Object.entries(LOADERS)) {
      assert.throws(() => withHome(home, () => load(writeConfig(bad))), /claudePath/, `${name} accepted ${JSON.stringify(bad)}`);
    }
  }
});

test('[R3][E5] only a leading ~/ is expanded: a bare ~, ~user/, or a relative path is still refused', () => {
  const { home } = fakeHome();
  assert.equal(withHome(home, () => loadRunConfig(writeConfig('~/.local/bin/claude')).claudePath.endsWith('claude')), true);
  for (const bad of ['~', '~me/.local/bin/claude', '.local/bin/claude', 'claude', './claude']) {
    for (const [name, load] of Object.entries(LOADERS)) {
      assert.throws(() => withHome(home, () => load(writeConfig(bad))), /claudePath/, `${name} accepted ${bad}`);
    }
  }
});

test('[R4] the shipped v3/run.config.json names ~/.local/bin/claude', () => {
  const shipped = JSON.parse(readFileSync(DEFAULT_RUN_CONFIG_PATH, 'utf8'));
  assert.equal(shipped.claudePath, '~/.local/bin/claude');
});
