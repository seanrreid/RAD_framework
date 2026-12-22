// The shipped run ceilings, and the PRD text that states them (PRD R13, Q5, Q12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const EXPECTED = {
  small: { usd: 1, minutes: 15 },
  normal: { usd: 3, minutes: 45 },
  hardCap: { usd: 10, minutes: 90 },
};
const shipped = () => JSON.parse(readFileSync(new URL('../run.config.json', import.meta.url), 'utf8')).ceilings;
const prd = () => readFileSync(new URL('../../docs/rad-v3-prd.md', import.meta.url), 'utf8');

/** One PRD entry (`R13.`, `Q5.`): its own line and the indented lines after it, on one line. */
function entry(id) {
  const lines = prd().split('\n');
  const start = lines.findIndex((l) => l.startsWith(`${id}.`));
  assert.notEqual(start, -1, `${id} not found in the PRD`);
  let end = start + 1;
  while (end < lines.length && /^\s+\S/.test(lines[end])) end += 1;
  return lines.slice(start, end).join(' ').replace(/\s+/g, ' ');
}

test('[R1] the shipped config carries the recalibrated ceilings', () => {
  assert.deepEqual(shipped(), EXPECTED);
});

test('[R2] PRD R13 states the ceilings the config ships', () => {
  const text = entry('R13');
  const found = (label) => {
    const m = new RegExp(`${label} \\(?\\$(\\d+(?:\\.\\d+)?) / (\\d+) min`).exec(text);
    assert.ok(m, `R13 does not state a ceiling for "${label}"`);
    return { usd: Number(m[1]), minutes: Number(m[2]) };
  };
  const stated = { small: found('small'), normal: found('normal'), hardCap: found('hard cap') };
  assert.deepEqual(stated, EXPECTED);
  assert.deepEqual(stated, shipped());
});

test('[R3][E1] PRD Q5 and Q12 both record the recalibration', () => {
  assert.match(entry('Q5'), /RECALIBRATED \(2026-12-22\)/);
  assert.match(entry('Q12'), /KEPT \(2026-12-22\)/);
});
