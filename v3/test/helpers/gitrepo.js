// Throwaway git repositories for the M2 gate tests. Isolated from the developer's git config.
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

/** `n` distinct lines, newline-terminated. */
export const lines = (n, prefix = 'line') =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

/** Make a temp directory (cleaned by the caller). */
export const makeTmp = (prefix = 'rad-m2-tmp-') => mkdtempSync(join(tmpdir(), prefix));

export function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'rad-m2-repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV }).trim();
  git('init', '-q');
  git('config', 'user.name', 'rad-test');
  git('config', 'user.email', 'rad@test.invalid');
  git('config', 'commit.gpgsign', 'false');
  const repo = {
    dir,
    git,
    write(rel, content) {
      const path = join(dir, rel);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      return repo;
    },
    remove(rel) {
      rmSync(join(dir, rel), { force: true });
      return repo;
    },
    rename(from, to) {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      git('mv', from, to);
      return repo;
    },
    /** Stage everything, commit (empty commits allowed) and return the new commit's sha. */
    commit(message = 'c') {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    /** A comparable fingerprint of everything the gate must not touch. */
    state() {
      return {
        head: git('rev-parse', 'HEAD'),
        status: git('status', '--porcelain'),
        refs: git('for-each-ref'),
        stash: git('stash', 'list'),
        worktrees: git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree')).length,
        index: git('ls-files', '-s'),
        config: git('config', '--local', '-l'),
      };
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return repo;
}
