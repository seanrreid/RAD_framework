// Installs the v3 runtime and the /rad skill into another git repository (v3/bin/rad-install --dir <target>).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeV1, RemoveRefusal } from './remove-v1.js';

const V3 = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const SOURCE_ROOT = dirname(V3);
const RUNTIME_DIRS = ['bin', 'src', 'prompt', 'templates'];
const RUNTIME_FILES = ['gate.config.json', 'run.config.json', 'package.json'];
const SKILL = '.claude/skills/rad/SKILL.md';
const MANIFEST = '.rad/v3/installed.json';
const USAGE = 'usage: rad-install --dir <target git repository>';

const SKILL_TEXT = `---
name: rad
description: "Draft a RAD v3 spec and red tests from a one-line idea. Runs the draft command, relays its single question to the user, and reports the result. Drafting only; never approves, starts, runs or lands anything."
---

# /rad: draft a spec from one idea

The user's idea: $ARGUMENTS

Draft a spec and red tests for the idea above, using the draft command. Do nothing beyond drafting.

## Steps

### 1. Get the idea

If the idea above is empty (no idea was given), ask the user for one idea in a single line and stop. Do not run the command without an idea.

### 2. Run the draft

From the repository root, run \`.rad/v3/bin/rad-run draft --idea "<the user's text>"\`, quoting the text safely. Read the JSON it prints.

### 3. If the result is a question

The draft asks exactly one question. Put the question to the user word for word, exactly as returned. Do not answer it yourself and do not guess an answer. Wait for the user's reply, then run:

\`.rad/v3/bin/rad-run draft --draft <id> --answer "<the user's reply>"\`

using the \`<id>\` from the result. Do not ask any other question: there is one question, and no second or further question from you.

## Reporting each result

- \`drafted\`: give the spec path and the files written. Print any lint problems verbatim, in full. Say that the files are uncommitted in the working tree, for the maintainer to read.
- \`out-of-bounds\`: name the paths the draft tried to write outside its bounds. Nothing was copied.
- \`exists\`: name the paths that already exist. Nothing was overwritten.
- \`second-question\`: the draft asked a second question, which is refused. Say so, quote it as returned, and stop. Do not answer it.
- A stopped draft (\`timeout\`, \`over-budget\` and the like): say how it stopped and list the partial files left behind.

## Rules

- Drafting is all this skill does. Approving, starting, running and landing a spec are the maintainer's own steps, never the agent's. Do not do them, and do not offer to.
- Do not stage or save the drafted files in version control; leave them in the working tree.
- Do not answer the draft's question on the user's behalf.
`;

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

class Refusal extends Error {}

function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

/** The files to install: target-relative path -> { content, mode }. */
function shippedFiles() {
  const files = new Map();
  const add = (abs) => {
    const rel = relative(V3, abs).split(sep).join('/');
    files.set(`.rad/v3/${rel}`, { content: readFileSync(abs), mode: statSync(abs).mode & 0o777 });
  };
  for (const d of RUNTIME_DIRS) if (existsSync(join(V3, d))) walk(join(V3, d)).forEach(add);
  for (const f of RUNTIME_FILES) add(join(V3, f));
  files.set(SKILL, { content: Buffer.from(SKILL_TEXT), mode: 0o644 });
  return files;
}

function readManifest(target) {
  const path = join(target, MANIFEST);
  if (!existsSync(path)) return null;
  const bad = (why) => new Refusal(`refusing: ${MANIFEST} ${why}`);
  let m;
  try {
    m = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw bad('is unreadable or not JSON');
  }
  const f = m && m.files;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw bad('does not map file paths to hashes');
  for (const [p, h] of Object.entries(f)) {
    if (typeof h !== 'string') throw bad('does not map file paths to hashes');
    const abs = resolve(target, p);
    if (!abs.startsWith(target + sep)) throw bad(`names a path outside the repository: ${p}`);
  }
  return f;
}

function fileHash(abs) {
  try {
    if (!lstatSync(abs).isFile()) return null;
    return sha(readFileSync(abs));
  } catch {
    return null;
  }
}

function checkTarget(dirArg) {
  if (!dirArg) throw new Refusal(USAGE);
  const given = resolve(dirArg);
  if (!existsSync(given) || !statSync(given).isDirectory()) throw new Refusal(`${dirArg} is not a git repository (it does not exist or is not a directory)`);
  const target = realpathSync(given);
  if (target === SOURCE_ROOT) throw new Refusal('refusing: the target is the RAD repository itself');
  let top;
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: target, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    top = realpathSync(top);
  } catch {
    throw new Refusal(`${dirArg} is not a git repository`);
  }
  if (top !== target) throw new Refusal(`${dirArg} is not a git repository (not the top level of one)`);
  return target;
}

function sourceCommit() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: SOURCE_ROOT, encoding: 'utf8' }).trim();
}

function run(argv) {
  const i = argv.indexOf('--dir');
  const target = checkTarget(i === -1 ? undefined : argv[i + 1]);
  const recorded = readManifest(target) ?? {};
  const files = shippedFiles();

  const problems = [];
  for (const path of files.keys()) {
    const abs = join(target, path);
    if (path in recorded) {
      if (fileHash(abs) !== recorded[path]) problems.push(`${path} (edited or deleted locally)`);
    } else if (existsSync(abs) || lstatExists(abs)) {
      problems.push(`${path} (exists and was not written by the installer)`);
    }
  }
  const stale = Object.keys(recorded).filter((p) => !files.has(p));
  for (const path of stale) {
    if (fileHash(join(target, path)) !== recorded[path]) problems.push(`${path} (edited or deleted locally)`);
  }
  if (problems.length) {
    throw new Refusal(`refusing, nothing changed. These files block the install:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }

  const manifest = { sourceCommit: sourceCommit(), files: {} };
  for (const [path, { content, mode }] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const abs = join(target, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    chmodSync(abs, mode);
    manifest.files[path] = sha(content);
  }
  for (const path of stale) rmSync(join(target, path), { force: true });
  writeFileSync(join(target, MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return `installed ${files.size} files into ${target}`;
}

function lstatExists(abs) {
  try {
    lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

export async function main(argv) {
  try {
    if (argv.includes('--remove-v1')) {
      const i = argv.indexOf('--dir');
      console.log(removeV1(i === -1 ? undefined : argv[i + 1]));
      return 0;
    }
    console.log(run(argv));
    return 0;
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof RemoveRefusal)) throw e;
    console.error(e.message);
    return 1;
  }
}
