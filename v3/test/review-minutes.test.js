// rad-review-minutes: a self-timed ledger comparing human review time on RAD and unmanaged tickets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/rad-review-minutes', import.meta.url));
const DEFAULT_LEDGER = '.rad/review-minutes.jsonl';
const DATE = '2026-12-22';
// Imported per test, so a missing module fails each test rather than the whole file.
const load = () => import('../src/review-minutes.js');

const withTmp = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'rad-review-minutes-'));
  try { return await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const row = (arm, minutes, extra) => ({ arm, minutes, ...extra });
const rows = (arm, minutesList, extra) => minutesList.map((m) => row(arm, m, extra));

/** Run the tool in `cwd`; `ledger` sets the override, otherwise the default path is used. */
function cli(cwd, args, ledger) {
  const { RAD_REVIEW_MINUTES_FILE: _drop, ...env } = process.env;
  if (ledger) env.RAD_REVIEW_MINUTES_FILE = ledger;
  return spawnSync(BIN, args, { cwd, encoding: 'utf8', env });
}

test('[R1] log appends rows to .rad/review-minutes.jsonl under the current directory', () => withTmp((dir) => {
  assert.equal(cli(dir, ['log', '--ref', 'T-1', '--arm', 'rad', '--minutes', '12.5', '--lines', '80']).status, 0);
  assert.equal(cli(dir, ['log', '--ref', 'T-2', '--arm', 'unmanaged', '--minutes', '20']).status, 0);
  const got = readFileSync(join(dir, DEFAULT_LEDGER), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(got.map(({ date, ...r }) => r), [
    { ref: 'T-1', arm: 'rad', minutes: 12.5, lines: 80 }, { ref: 'T-2', arm: 'unmanaged', minutes: 20 },
  ]);
  assert.ok(got.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date)));
}));

test('[R1] RAD_REVIEW_MINUTES_FILE overrides the ledger path', () => withTmp((dir) => {
  const file = join(dir, 'nested', 'ledger.jsonl');
  assert.equal(cli(dir, ['log', '--ref', 'T-1', '--arm', 'rad', '--minutes', '5'], file).status, 0);
  assert.equal(existsSync(file), true);
  assert.equal(existsSync(join(dir, DEFAULT_LEDGER)), false);
}));

test('[R1] buildEntry trims text and keeps optional fields only when given', async () => {
  const { buildEntry } = await load();
  assert.deepEqual(
    buildEntry({ ref: ' PR-12 ', arm: 'rad', minutes: '18.5', lines: '0', rounds: '2', note: ' ok ' }, DATE),
    { date: DATE, ref: 'PR-12', arm: 'rad', minutes: 18.5, lines: 0, rounds: 2, note: 'ok' },
  );
  assert.deepEqual(buildEntry({ ref: 'x', arm: 'unmanaged', minutes: 5, note: '  ' }, DATE), { date: DATE, ref: 'x', arm: 'unmanaged', minutes: 5 });
});

test('[R2][E1] an absent or empty ledger reports n=0 for both arms and no comparison', () => withTmp((dir) => {
  const file = join(dir, 'empty.jsonl');
  writeFileSync(file, '');
  for (const out of [cli(dir, ['report']), cli(dir, ['report'], file)]) {
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /rad\s+n=0\s+insufficient \(need 5\)/);
    assert.match(out.stdout, /unmanaged\s+n=0\s+insufficient \(need 5\)/);
    assert.match(out.stdout, /not enough tickets in both arms yet/);
  }
}));

test('[R2] medians are compared only when both arms have five rows', async () => {
  const { MIN_PER_ARM, buildReport, formatReport } = await load();
  assert.equal(MIN_PER_ARM, 5);
  const thin = buildReport([...rows('rad', [10, 12, 14, 16, 18]), ...rows('unmanaged', [20, 30, 40, 50])]);
  assert.equal(thin.arms.rad.medianMinutes, 14);
  assert.equal(thin.arms.unmanaged.medianMinutes, null);
  assert.equal(thin.medianRatio, null);
  const text = (rad, unmanaged) => formatReport(buildReport([...rows('rad', rad), ...rows('unmanaged', unmanaged)]), 'f');
  assert.match(text([10, 10, 10, 10, 10], [20, 20, 20, 20, 20]), /50% lower than unmanaged/);
  assert.match(text([30, 30, 30, 30, 30], [20, 20, 20, 20, 20]), /50% higher than unmanaged/);
});

test('[R2] minutes per 100 lines skip rows without a size, and rounds are a median', async () => {
  const { buildReport, mean, median } = await load();
  const rad = [10, 20, 30, 40, 50].map((m, i) => row('rad', m, { lines: i === 0 ? 0 : 100, rounds: 1 }));
  const { arms, medianRatio } = buildReport([...rad, ...rows('unmanaged', [20, 40, 60, 80, 100], { lines: 200, rounds: 3 })]);
  assert.equal(arms.rad.sizedN, 4);
  assert.equal(arms.rad.medianMinutesPer100Lines, 35);
  assert.equal(arms.unmanaged.medianMinutesPer100Lines, 30);
  assert.equal(arms.unmanaged.medianRounds, 3);
  assert.equal(medianRatio, 0.5);
  assert.deepEqual([mean([]), median([]), median([4, 1, 2, 3])], [null, null, 2.5]);
});

test('[R2][E4] unusable rows are skipped and named on stderr by file and line', () => withTmp((dir) => {
  const file = join(dir, 'ledger.jsonl');
  const bad = ['{not json', 'null', '[1,2]', '42', JSON.stringify(row('swarm', 10)), JSON.stringify(row('rad', 0))];
  writeFileSync(file, [JSON.stringify(row('rad', 10)), '', ...bad].join('\n'));
  const out = cli(dir, ['report'], file);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /rad\s+n=1/);
  for (let line = 3; line <= 8; line++) assert.match(out.stderr, new RegExp(`ledger\\.jsonl:${line}\\b`));
  assert.doesNotMatch(out.stderr, /ledger\.jsonl:[12]\b/);
}));

test('[R3][E2][E3] invalid log input exits 2 with the reason and writes nothing', () => withTmp((dir) => {
  const cases = [
    [['--arm', 'rad', '--minutes', '5'], /--ref/], [['--ref', '  ', '--arm', 'rad', '--minutes', '5'], /--ref/],
    [['--ref', 'x', '--arm', 'swarm', '--minutes', '5'], /--arm/], [['--ref', 'x', '--minutes', '5'], /--arm/],
    ...['0', '-3', 'abc', ''].map((m) => [['--ref', 'x', '--arm', 'rad', `--minutes=${m}`], /--minutes/]),
    ...['-1', '1.5', 'abc'].map((n) => [['--ref', 'x', '--arm', 'rad', '--minutes', '5', `--lines=${n}`], /--lines/]),
  ];
  for (const [args, reason] of cases) {
    const out = cli(dir, ['log', ...args]);
    assert.equal(out.status, 2, args.join(' '));
    assert.match(out.stderr, reason, args.join(' '));
  }
  assert.equal(existsSync(join(dir, DEFAULT_LEDGER)), false);
}));

test('[R3] no command or an unknown one exits 2 with usage', () => withTmp((dir) => {
  for (const args of [[], ['frobnicate']]) {
    const out = cli(dir, args);
    assert.equal(out.status, 2);
    assert.match(out.stderr, /usage: rad-review-minutes/);
  }
}));
