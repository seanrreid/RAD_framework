// A snapshot commit (spec + frozen checks + a little source) followed by a head commit, ready to gate.
import { rmSync } from 'node:fs';
import { makeRepo, makeTmp, lines } from './gitrepo.js';
import { specText } from './spec.js';
import { writeConfig, runGateCli } from './gate.js';

export const SPEC_PATH = 'SPEC.md';

/** Head change that makes a small, in-scope, non-empty diff (one added line). */
export const touchApp = (repo) => repo.write('src/app.js', lines(3) + 'added\n');

/**
 * @param {object} [o]
 * @param {Record<string,string>} [o.snapshotFiles] extra files committed in the snapshot
 * @param {object} [o.specOpts]   passed to specText
 * @param {(repo:object)=>void} [o.change]  mutates the working tree before the head commit
 * @param {object} [o.config]     overrides merged into the gate config
 */
export function scenario({ snapshotFiles = {}, specOpts = {}, change = () => {}, config = {} } = {}) {
  const repo = makeRepo();
  repo.write('src/app.js', lines(3));
  repo.write('frozen/ok.js', 'process.exit(0);\n');
  for (const [path, content] of Object.entries(snapshotFiles)) repo.write(path, content);
  repo.write(SPEC_PATH, specText(specOpts));
  const snapshot = repo.commit('snapshot');
  change(repo);
  const head = repo.commit('head');
  const tmp = makeTmp('rad-m2-gatetmp-');
  const configPath = writeConfig(config);
  const args = (extra = []) =>
    ['--repo', repo.dir, '--spec', SPEC_PATH, '--snapshot', snapshot, '--head', head, '--config', configPath, ...extra];
  const run = ({ env = {}, argv } = {}) => runGateCli(argv ?? args(), { env: { TMPDIR: tmp, ...env } });
  const cleanup = () => {
    repo.cleanup();
    rmSync(tmp, { recursive: true, force: true });
  };
  return { repo, snapshot, head, tmp, configPath, args, run, cleanup };
}
