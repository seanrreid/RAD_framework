// M5b: turn a launchRepo/loopRepo fixture into a repository on `main` with a local bare `origin`.
import { rmSync } from 'node:fs';
import { makeTmp } from './gitrepo.js';
import { sh } from './landfix.js';

export function landRepoFrom(L) {
  L.repo.git('branch', '-M', 'main');
  const originDir = makeTmp('rad-m5b-origin-');
  sh(originDir, 'init', '-q', '--bare', '-b', 'main');
  L.repo.git('remote', 'add', 'origin', originDir);
  L.repo.git('push', '-q', 'origin', 'main');
  return { originDir, cleanup: () => rmSync(originDir, { recursive: true, force: true }) };
}
