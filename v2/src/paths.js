// Path matchers for the spec lint (R5 size computation, R29 frozen coverage).

/**
 * JS copy of RAD_SELF_PROTECTED_PATTERN from scripts/lib/plan-paths.sh. The shell
 * constant is literal and non-configurable; static.test.js drift-tests this copy
 * against it, so edit both together.
 */
export const SELF_PROTECTED_PATTERN =
  String.raw`^harness/|^scripts/|^\.claude/|^\.codex/|^\.agents/skills/|^\.agents/state/|(^|/)gates\.ya?ml$|(^|/)matrix\.ya?ml$|^\.rad/`;

const PROTECTED_RE = new RegExp(SELF_PROTECTED_PATTERN);

const MANIFEST_NAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lock', 'bun.lockb', 'requirements.txt', 'Pipfile', 'Pipfile.lock', 'poetry.lock',
  'pyproject.toml', 'go.mod', 'go.sum', 'Cargo.toml', 'Cargo.lock', 'Gemfile', 'Gemfile.lock',
  'composer.json', 'composer.lock',
]);

const CI_RE = /^(\.github\/workflows\/|\.circleci\/|\.buildkite\/)|^(\.gitlab-ci\.ya?ml|Jenkinsfile|azure-pipelines\.ya?ml)$/;

// Deliberately broad: a false positive only forces `normal` size, a false negative skips approval.
const CONFIG_BASENAME_RE =
  /^(\.env.*|.*\.config\.[cm]?[jt]s|.*config.*\.(json|ya?ml|toml|ini)|.*\.(ya?ml|toml|ini)|.*schema.*\.(json|ya?ml|sql|prisma|graphql)|schema\.[a-z]+|tsconfig.*\.json|\.eslintrc.*|\.prettierrc.*|Dockerfile.*)$/i;
const CONFIG_DIR_RE = /(^|\/)(migrations|config)\//;

const WILDCARD_RE = /[*?[\]{}]/;

/**
 * Normalise a repo-relative path. Returns {ok:true, path} or {ok:false, error}; never throws.
 * Rejects empty, absolute, backslash and `..` paths; strips leading `./` and collapses `//`.
 */
export function normalisePath(input) {
  if (typeof input !== 'string' || input.trim() === '') return { ok: false, error: 'path is empty or not a string' };
  if (input.includes('\\')) return { ok: false, error: `backslash in path: ${input}` };
  if (input.startsWith('/')) return { ok: false, error: `absolute path: ${input}` };
  const segments = input.trim().split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) return { ok: false, error: `parent traversal in path: ${input}` };
  if (segments.length === 0) return { ok: false, error: 'path is empty after normalisation' };
  const trailing = input.trim().endsWith('/') ? '/' : '';
  return { ok: true, path: segments.join('/') + trailing };
}

function withNormalised(input, predicate, onInvalid) {
  const n = normalisePath(input);
  return n.ok ? predicate(n.path) : onInvalid;
}

const basename = (p) => p.replace(/\/$/, '').split('/').pop();

/** True when the path is in the self-protected set. An invalid path is reported protected (fail closed). */
export function isProtected(input) {
  return withNormalised(input, (p) => PROTECTED_RE.test(p), true);
}

export const isManifest = (input) => withNormalised(input, (p) => MANIFEST_NAMES.has(basename(p)), false);

export const isCiFile = (input) => withNormalised(input, (p) => CI_RE.test(p), false);

export const isConfigFile = (input) =>
  withNormalised(input, (p) => CONFIG_BASENAME_RE.test(basename(p)) || CONFIG_DIR_RE.test(p), false);

export const hasWildcard = (input) => typeof input === 'string' && WILDCARD_RE.test(input);

function escapeRegex(ch) {
  return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob) {
  const g = glob.endsWith('/') ? `${glob}**` : glob;
  let out = '';
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith('**/', i)) { out += '(?:.*/)?'; i += 2; }
    else if (g.startsWith('**', i)) { out += '.*'; i += 1; }
    else if (g[i] === '*') out += '[^/]*';
    else if (g[i] === '?') out += '[^/]';
    else out += escapeRegex(g[i]);
  }
  return new RegExp(`^${out}$`);
}

/**
 * True when `input` lies inside one of `globs`. A trailing-slash directory is covered when
 * a glob contains it (`v2/test/` is inside `v2/test/**`). Invalid paths are never covered.
 */
export function coveredBy(input, globs) {
  const n = normalisePath(input);
  if (!n.ok || !Array.isArray(globs)) return false;
  return globs.some((raw) => {
    const g = normalisePath(raw);
    return g.ok && globToRegExp(g.path).test(n.path);
  });
}
