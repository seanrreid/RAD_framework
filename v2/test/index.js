// Entry point for `node --test v2/test/`. Node >=26 no longer expands a bare directory argument:
// the runner spawns `node v2/test`, which resolves to this file. Older Node expands the directory
// itself and runs every *.js here as its own test file, so this file must then import nothing
// (otherwise each suite would run twice). Detect which case we are in from argv[1].
import { readdirSync } from 'node:fs';
import { basename } from 'node:path';

const ranAsDirectoryModule = basename(process.argv[1] ?? '') !== 'index.js';
if (ranAsDirectoryModule) {
  const dir = new URL('./', import.meta.url);
  const suites = readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
  if (suites.length === 0) throw new Error('v2/test/index.js: no *.test.js suites found');
  for (const f of suites) await import(new URL(f, dir).href);
}
