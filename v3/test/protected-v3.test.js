// v3's own source is a protected path, so a spec that edits RAD itself is always `normal` size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isProtected } from '../src/paths.js';
import { parseSpec } from '../src/spec.js';
import { computeSize } from '../src/lint-static.js';

const sizeOfScope = (scope) => computeSize(parseSpec(`# T\nIntent: x\nScope: ${scope}\nDeletes: none\nFrozen: t/a.test.js\n`));

test('[R4] every path under the top-level v3/ is protected', () => {
  for (const p of ['v3/src/gate.js', './v3/src/gate.js', 'v3/bin/rad-gate', 'v3/prompt/session.md', 'v3/test/a.test.js', 'v3/']) {
    assert.equal(isProtected(p), true, p);
  }
});

test('[R4] a one-file spec inside v3/ is normal size, and the reason names the path', () => {
  const size = sizeOfScope('v3/src/gate.js');
  assert.equal(size.size, 'normal');
  assert.match(JSON.stringify(size), /v3\/src\/gate\.js is a protected path/);
});

test('[R4][E5] v3 deeper in the tree, or as a prefix, is not protected, and v1 paths still are', () => {
  for (const p of ['docs/v3/x.md', 'v3x/a.js', 'src/v3/a.js']) assert.equal(isProtected(p), false, p);
  for (const p of ['v3/src/gate.js', 'harness/x.js', 'scripts/a.sh', '.rad/config.yml']) assert.equal(isProtected(p), true, p);
});
