// Fixtures for the M5c draft tests: a repo with specs (one with an event log), a fake claude that writes the files a
// scripted draft session would, and a runner config with a `draft` ceiling.
import { realpathSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runRepo, SPEC } from './runrepo.js';
import { makeFakeClaude, writeRunConfig, init, assistant, result, MODEL, SESSION_ID } from './launchrepo.js';
import { makeTmp } from './gitrepo.js';
import { specText } from './spec.js';
import { logPath } from '../../src/events.js';
import { runDir } from '../../src/launch.js';

export { SPEC, MODEL, SESSION_ID, result };

export const IDEA = 'Add a greeting command to the tool please now';
export const SLUG_PATH = 'docs/specs/add-a-greeting-command-to-the.md';
export const DONE_SPEC = 'docs/done-spec.md';
export const FROZEN_FILE = 'frozen/draft.js';
export const CHECK = `node ${FROZEN_FILE}`;

export const specBody = (opts = {}) => `# Greeting command\n${specText({ checks: [CHECK], ...opts })}`;
export const DEFAULT_WRITES = (path = SLUG_PATH, body = specBody()) => ({ [path]: body, [FROZEN_FILE]: 'process.exit(1);\n' });

/** One fake draft session: init, file writes, extra steps, a result whose text is `text`. */
export function session({ write = DEFAULT_WRITES(), text = 'drafted', exit = 0, res, sid = SESSION_ID, extra = [] } = {}) {
  return { steps: [{ print: [init(MODEL, sid)] }, { write }, ...extra, { print: [assistant({ input_tokens: 2, output_tokens: 5 }), res ?? result({ result: text })] }, { exit }] };
}
export const question = (text = 'Which shell should it target?') => session({ write: {}, text: `QUESTION: ${text}` });

/** A repo with spec.md (has an event log), a done spec (has one too), an old spec (no log) and untracked files. */
export function draftRepo({ invocations = [session()], config = {} } = {}) {
  const r = runRepo({ files: { [DONE_SPEC]: specBody(), 'docs/old-spec.md': specBody(), 'docs/guide.md': 'guide\n' } });
  const fake = makeFakeClaude({ invocations });
  const runsRoot = makeTmp('rad-m5c-runs-');
  const configPath = writeRunConfig(fake.path, { runsRoot, draft: { usd: 2, minutes: 15 }, ...config });
  if (r.approve().status !== 0) throw new Error('fixture: approve failed');
  if (r.run(['approve', '--spec', DONE_SPEC]).status !== 0) throw new Error('fixture: approve of the done spec failed');
  r.repo.write('reports/secret.md', 'untracked report\n');
  r.repo.write('notes.txt', 'untracked notes\n');
  const draft = (args = [], opts = {}) => r.run(['draft', ...args, '--config', configPath], opts);
  const idea = (text = IDEA, extra = [], opts = {}) => draft(['--idea', text, ...extra], opts);
  const answer = (id, text = 'The fish shell.', opts = {}) => draft(['--draft', id, '--answer', text], opts);
  const state = () => ({
    head: r.repo.git('rev-parse', 'HEAD'), refs: r.repo.git('for-each-ref'), index: r.repo.git('ls-files', '-s'),
    status: r.repo.git('status', '--porcelain', '--untracked-files=all'), log: existsSync(logPath(r.repo.dir, SPEC)) ? readFileSync(logPath(r.repo.dir, SPEC), 'utf8') : '',
  });
  const cleanup = () => {
    r.cleanup();
    rmSync(fake.dir, { recursive: true, force: true });
    rmSync(runsRoot, { recursive: true, force: true });
  };
  const draftDir = (id) => runDir(r.repo.dir, join('drafts', id), runsRoot);
  const prompt = (i = 0) => { const argv = fake.recordAt(i).argv; return argv[argv.indexOf('-p') + 1]; };
  const real = (p) => realpathSync(p);
  return { ...r, dir: r.repo.dir, fake, runsRoot, configPath, draft, idea, answer, state, cleanup, draftDir, prompt, real };
}
