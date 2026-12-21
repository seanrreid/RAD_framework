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

const SKILL_SOURCE = '.rad/skills/rad/SKILL.md';

/** Build the installed Claude skill from this repository's skill source. */
function buildSkill() {
  const missing = () => new Refusal(`refusing, nothing changed: the skill source ${SKILL_SOURCE} is missing or unusable`);
  const abs = join(SOURCE_ROOT, SKILL_SOURCE);
  let text;
  try {
    if (!statSync(abs).isFile()) throw missing();
    text = readFileSync(abs, 'utf8');
  } catch {
    throw missing();
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!text.trim() || !m) throw missing();
  const lines = m[1].split(/\r?\n/);
  const field = (key) => {
    const i = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (i === -1) return null;
    const parts = [lines[i].slice(key.length + 1).trim()];
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j]); j++) parts.push(lines[j].trim());
    return parts.join(' ').replace(/^[>|][+-]?\s*/, '').replace(/\s+/g, ' ').trim().replace(/^"(.*)"$/, '$1');
  };
  const name = field('name');
  const description = field('description');
  if (!name || !description) throw missing();
  const body = m[2].replace(/^\s+/, '').replaceAll('{{args}}', '$ARGUMENTS').replace(/(?<!\.rad\/)v3\/bin\//g, '.rad/v3/bin/');
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
}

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
  files.set(SKILL, { content: Buffer.from(buildSkill()), mode: 0o644 });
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
