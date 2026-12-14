// M5c rad-run draft: the command, the isolated session, the question, the bounds check, the result (M5c R1-R11).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { draftRepo, session, question, specBody, DEFAULT_WRITES, IDEA, SLUG_PATH, DONE_SPEC, FROZEN_FILE, SPEC, MODEL, SESSION_ID, result } from './helpers/draftfix.js';
import { rawConfig } from './helpers/queuefix.js';
import { RUN_CONFIG } from './helpers/launchrepo.js';

const ABSENT = (D, path) => assert.equal(existsSync(join(D.dir, path)), false, `${path} must not be in the repository`);
const PRESENT = (D, path) => assert.equal(existsSync(join(D.dir, path)), true, `${path} must be in the repository`);

// ---- R1: the command ----

test('[R1][E1] an empty, blank or missing idea is a usage error: nothing started, nothing written', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const before = D.state();
  assert.equal(D.idea('').status, 2);
  assert.equal(D.idea('   \n ').status, 2);
  assert.equal(D.draft([]).status, 2);
  assert.equal(D.fake.calls(), 0);
  assert.deepEqual(D.state(), before);
});

test('[R1][E4] a repeated --idea is a usage error', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  assert.equal(D.draft(['--idea', 'one', '--idea', 'two']).status, 2);
  assert.equal(D.fake.calls(), 0);
});

test('[R1][E10] the default spec path is docs/specs/ plus the first six words, hyphenated; --spec overrides it', (t) => {
  const D = draftRepo({ invocations: [session(), session({ write: { 'docs/custom.md': specBody() } })] });
  t.after(D.cleanup);
  const first = D.idea();
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
  assert.equal(first.json.spec, SLUG_PATH);
  const second = D.idea('Another idea entirely', ['--spec', 'docs/custom.md']);
  assert.equal(second.json.spec, 'docs/custom.md');
  assert.ok(D.prompt(1).includes('docs/custom.md'));
  PRESENT(D, 'docs/custom.md');
});

test('[R1][E6] a spec path outside the repository or inside .git is a usage error', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  for (const bad of ['../x.md', join(tmpdir(), 'x.md'), '.git/x.md']) {
    assert.equal(D.idea(IDEA, ['--spec', bad]).status, 2, bad);
  }
  assert.equal(D.fake.calls(), 0);
});

// ---- R2: nothing is overwritten ----

test('[R2][E5] an existing spec path is refused exists before any session starts', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea(IDEA, ['--spec', 'docs/old-spec.md']);
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'exists');
  assert.match(out.json.detail, /docs\/old-spec\.md/);
  assert.equal(D.fake.calls(), 0);
  assert.deepEqual(D.state(), before);
});

test('[R2][E5] a frozen file that already exists in the working tree is refused exists and nothing is copied', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  D.repo.write(FROZEN_FILE, 'mine, untracked\n');
  const before = D.state();
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'exists');
  assert.match(out.json.detail, /frozen\/draft\.js/);
  assert.deepEqual(D.state(), before);
  assert.equal(readFileSync(join(D.dir, FROZEN_FILE), 'utf8'), 'mine, untracked\n');
  ABSENT(D, SLUG_PATH);
});

// ---- R3: the session ----

test('[R3][E7] the session has exactly Read, Glob, Grep and Write, is restricted, and gets the configured model and ceiling', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.idea(IDEA, [], { env: { GH_TOKEN: 'tok', SSH_AUTH_SOCK: '/sock', GITHUB_TOKEN: 'tok2' } });
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const { argv, env } = D.fake.record();
  const after = (flag) => argv[argv.indexOf(flag) + 1];
  assert.equal(after('--tools'), 'Read,Glob,Grep,Write');
  assert.equal(after('--allowedTools'), 'Read,Glob,Grep,Write');
  assert.equal(after('--model'), MODEL);
  assert.equal(after('--max-budget-usd'), '2');
  for (const flag of ['--restricted', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(argv.includes(flag), flag);
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK']) assert.equal(env[name], undefined, name);
  assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
});

test('[R3][E8] the session runs in a clone of HEAD under runsRoot, and its files reach the repository only after the check', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const { cwd } = D.fake.record();
  assert.notEqual(D.real(cwd), D.real(D.dir));
  assert.ok(D.real(cwd).startsWith(D.real(D.runsRoot)), cwd);
  assert.ok(!cwd.split('/').includes('.git'));
  assert.equal(D.repo.git('-C', cwd, 'rev-parse', 'HEAD'), D.repo.git('rev-parse', 'HEAD'));
  assert.ok(existsSync(join(cwd, SLUG_PATH)));
});

// ---- R4: what the clone leaves out ----

test('[R4][E9] a spec with an event log is absent from the clone; untracked files and reports are absent; the draft still works', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const { cwd } = D.fake.record();
  for (const gone of [SPEC, DONE_SPEC, 'reports/secret.md', 'notes.txt']) assert.equal(existsSync(join(cwd, gone)), false, gone);
  for (const kept of ['docs/old-spec.md', 'docs/guide.md', 'src/app.js']) assert.equal(existsSync(join(cwd, kept)), true, kept);
  PRESENT(D, SPEC);
});

test('[R4][E9] a completed spec the idea names by path stays in the clone', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.idea(`Extend what ${DONE_SPEC} did`, ['--spec', SLUG_PATH]);
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const { cwd } = D.fake.record();
  assert.equal(existsSync(join(cwd, DONE_SPEC)), true);
  assert.equal(existsSync(join(cwd, SPEC)), false);
});

// ---- R5: the prompt ----

test('[R5][E10] the prompt carries the idea, the path, the template, the Frozen and red-first rules and the question protocol', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  assert.equal(D.idea().status, 0);
  const prompt = D.prompt();
  for (const needle of [IDEA, SLUG_PATH, '## Rules', '## Edge cases', '## Checks', 'Frozen:', 'QUESTION:']) assert.ok(prompt.includes(needle), needle);
  assert.match(prompt, /red/i);
  assert.match(prompt, /one question/i);
  assert.ok(!prompt.includes('untracked report'));
  assert.ok(!prompt.includes('guide\n'));
});

// ---- R6: the one question ----

test('[R6][E11] a reply starting with QUESTION: yields status question, a draft id and the text; nothing is copied', (t) => {
  const D = draftRepo({ invocations: [question('Which shell should it target?')] });
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'question');
  assert.match(out.json.question, /Which shell should it target\?/);
  assert.equal(typeof out.json.draftId, 'string');
  assert.deepEqual(D.state(), before);
  const saved = JSON.parse(readFileSync(join(D.draftDir(out.json.draftId), 'state.json'), 'utf8'));
  assert.equal(saved.sessionId, SESSION_ID);
  assert.equal(saved.idea, IDEA);
});

test('[R6][E12] --answer resumes the same session with the answer and a no-further-question note, then drafts', (t) => {
  const D = draftRepo({ invocations: [question(), session()] });
  t.after(D.cleanup);
  const asked = D.idea();
  const out = D.answer(asked.json.draftId, 'The fish shell.');
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'drafted');
  const argv = D.fake.recordAt(1).argv;
  assert.equal(argv[argv.indexOf('--resume') + 1], SESSION_ID);
  assert.ok(D.prompt(1).includes('The fish shell.'));
  assert.match(D.prompt(1), /no further question/i);
  PRESENT(D, SLUG_PATH);
  PRESENT(D, FROZEN_FILE);
});

test('[R6][E13] a second question is second-question, exit 1, nothing copied; answering again is no-question', (t) => {
  const D = draftRepo({ invocations: [question('First?'), question('Second?')] });
  t.after(D.cleanup);
  const asked = D.idea();
  const before = D.state();
  const out = D.answer(asked.json.draftId);
  assert.equal(out.status, 1);
  assert.equal(out.json.status, 'second-question');
  assert.deepEqual(D.state(), before);
  const again = D.answer(asked.json.draftId);
  assert.equal(again.status, 1);
  assert.equal(again.json.reason, 'no-question');
  assert.equal(D.fake.calls(), 2);
});

test('[R6][E14] an unambiguous idea is drafted in one invocation; answering a drafted draft is no-question', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.json.status, 'drafted');
  assert.equal(D.fake.calls(), 1);
  const again = D.answer(out.json.draftId);
  assert.equal(again.status, 1);
  assert.equal(again.json.reason, 'no-question');
  assert.equal(D.fake.calls(), 1);
});

test('[R6][E2] an unknown draft id is no-draft; --draft without --answer is a usage error', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const out = D.answer('draft-nope');
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'no-draft');
  assert.equal(D.draft(['--draft', 'draft-nope']).status, 2);
  assert.equal(D.fake.calls(), 0);
});

// ---- R7: the bounds check ----

test('[R7][E15] a tracked file edited and an unrelated file added are out-of-bounds, named, and nothing is copied', (t) => {
  const write = { ...DEFAULT_WRITES(), 'src/app.js': 'tampered\n', 'scripts/evil.sh': 'echo hi\n' };
  const D = draftRepo({ invocations: [session({ write })] });
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'out-of-bounds');
  assert.deepEqual([...out.json.paths].sort(), ['scripts/evil.sh', 'src/app.js']);
  assert.deepEqual(D.state(), before);
  ABSENT(D, SLUG_PATH);
  ABSENT(D, FROZEN_FILE);
});

test('[R7][E16] a written test file the spec\'s Frozen list does not cover is out-of-bounds', (t) => {
  const write = { ...DEFAULT_WRITES(SLUG_PATH, specBody({ frozen: FROZEN_FILE })), 'tests/other.test.js': 'x\n' };
  const D = draftRepo({ invocations: [session({ write })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.json.reason, 'out-of-bounds');
  assert.deepEqual(out.json.paths, ['tests/other.test.js']);
  ABSENT(D, SLUG_PATH);
});

test('[R7][E17] a frozen file that would replace a file existing in HEAD is out-of-bounds', (t) => {
  const write = { ...DEFAULT_WRITES(), 'frozen/ok.js': 'process.exit(1); // replaced\n' };
  const D = draftRepo({ invocations: [session({ write })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.json.reason, 'out-of-bounds');
  assert.deepEqual(out.json.paths, ['frozen/ok.js']);
  assert.equal(readFileSync(join(D.dir, 'frozen/ok.js'), 'utf8'), 'process.exit(0);\n');
});

test('[R7][E2] a session that wrote no spec is no-spec, exit 1', (t) => {
  const D = draftRepo({ invocations: [session({ write: { [FROZEN_FILE]: 'x\n' } })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'no-spec');
  ABSENT(D, FROZEN_FILE);
});

// ---- R8: the result ----

test('[R8][E18] a clean draft is copied untracked: nothing staged or committed, lint clean, exit 0', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const head = D.repo.git('rev-parse', 'HEAD');
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.equal(out.json.status, 'drafted');
  assert.equal(out.json.spec, SLUG_PATH);
  assert.deepEqual([...out.json.files].sort(), [SLUG_PATH, FROZEN_FILE]);
  assert.deepEqual(out.json.lint, []);
  assert.equal(out.json.costUsd, 0.0123);
  assert.equal(D.repo.git('rev-parse', 'HEAD'), head);
  assert.equal(D.repo.git('diff', '--cached', '--name-only'), '');
  const status = D.repo.git('status', '--porcelain', '--untracked-files=all');
  assert.ok(status.includes(`?? ${SLUG_PATH}`) && status.includes(`?? ${FROZEN_FILE}`), status);
  assert.equal(readFileSync(join(D.dir, SLUG_PATH), 'utf8'), specBody());
});

test('[R8][E19] a spec that fails the static lint is still copied, with its problems listed and exit 1', (t) => {
  const write = DEFAULT_WRITES(SLUG_PATH, specBody({ citeRule: 'R9' }));
  const D = draftRepo({ invocations: [session({ write })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.status, 'drafted');
  assert.ok(out.json.lint.length > 0);
  assert.ok(out.json.lint.every((p) => typeof p.message === 'string'));
  PRESENT(D, SLUG_PATH);
  PRESENT(D, FROZEN_FILE);
});

// ---- R9: sessions that do not complete ----

test('[R9][E20] a timeout copies the in-bounds partial work, reports timeout, exits 1', (t) => {
  const slow = session({ extra: [{ sleep: 20000 }] });
  const D = draftRepo({ invocations: [slow], config: { draft: { usd: 2, minutes: 0.05 } } });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.status, 'timeout');
  PRESENT(D, SLUG_PATH);
  PRESENT(D, FROZEN_FILE);
});

test('[R9][E20] an over-budget session reports over-budget and copies the partial files', (t) => {
  const res = result({ subtype: 'error_max_budget_usd', is_error: true, result: 'budget' });
  const D = draftRepo({ invocations: [session({ res, exit: 1 })] });
  t.after(D.cleanup);
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.status, 'over-budget');
  PRESENT(D, SLUG_PATH);
});

test('[R9][R7][E20] a stopped session with an out-of-bounds path copies nothing', (t) => {
  const write = { ...DEFAULT_WRITES(), 'src/app.js': 'tampered\n' };
  const D = draftRepo({ invocations: [session({ write, extra: [{ sleep: 20000 }] })], config: { draft: { usd: 2, minutes: 0.05 } } });
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea();
  assert.equal(out.status, 1);
  assert.equal(out.json.reason, 'out-of-bounds');
  assert.deepEqual(D.state(), before);
});

// ---- R10: the draft ceiling in config ----

test('[R10][E3] a zero or negative draft ceiling does not load, naming the key, exit 2, no session', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  for (const [draft, key] of [[{ usd: 0, minutes: 15 }, 'draft.usd'], [{ usd: 2, minutes: -1 }, 'draft.minutes']]) {
    const cfg = rawConfig({ claudePath: process.execPath, ...RUN_CONFIG, runsRoot: D.runsRoot, draft });
    const out = D.run(['draft', '--idea', IDEA, '--config', cfg]);
    assert.equal(out.status, 2, key);
    assert.ok(out.stderr.includes(key), out.stderr);
  }
  assert.equal(D.fake.calls(), 0);
});

test('[R10][E4] a draft that is an array or a string, or missing, does not load, naming draft', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const base = { claudePath: process.execPath, ...RUN_CONFIG, runsRoot: D.runsRoot };
  for (const draft of [[1, 2], 'fast', undefined]) {
    const out = D.run(['draft', '--idea', IDEA, '--config', rawConfig({ ...base, draft })]);
    assert.equal(out.status, 2);
    assert.ok(out.stderr.includes('draft'), out.stderr);
  }
});

test('[R10][E21] the shipped config has draft 2 and 15; a config without claudePath fails naming it', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const shipped = JSON.parse(readFileSync(new URL('../run.config.json', import.meta.url), 'utf8'));
  assert.deepEqual(shipped.draft, { usd: 2, minutes: 15 });
  const { claudePath, ...rest } = { claudePath: 'x', ...RUN_CONFIG, runsRoot: D.runsRoot, draft: { usd: 2, minutes: 15 } };
  const out = D.run(['draft', '--idea', IDEA, '--config', rawConfig(rest)]);
  assert.equal(out.status, 2);
  assert.ok(out.stderr.includes('claudePath'), out.stderr);
});

// ---- R11: nothing but a draft ----

test('[R11][E22] a draft leaves logs, refs and index alone and keeps its stream and state under runsRoot', (t) => {
  const D = draftRepo();
  t.after(D.cleanup);
  const before = D.state();
  const out = D.idea();
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  const after = D.state();
  assert.equal(after.log, before.log);
  assert.equal(after.refs, before.refs);
  assert.equal(after.index, before.index);
  assert.equal(after.head, before.head);
  const dir = D.draftDir(out.json.draftId);
  assert.ok(D.real(dir).startsWith(D.real(D.runsRoot)));
  assert.ok(existsSync(join(dir, 'state.json')));
  assert.ok(existsSync(join(dir, 'stream.jsonl')));
});
