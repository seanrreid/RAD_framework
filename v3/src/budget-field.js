// The `Budget:` header (PRD R13; M4a R2): `default`, or `$<amount>` and/or `<minutes> min`, separated by `/` or `,`.

const PART_SPLIT_RE = /[/,]/;
const USD_RE = /^\$(\d+(?:\.\d+)?)$/;
const MINUTES_RE = /^(\d+)\s*min$/i;

/**
 * Parse a Budget value. Pure; never throws.
 * @param {string} value
 * @returns {{ok: true, usd?: number, minutes?: number} | {ok: false, error: string}}
 */
export function parseBudget(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return { ok: false, error: 'Budget is empty' };
  if (text.toLowerCase() === 'default') return { ok: true };
  const out = { ok: true };
  for (const raw of text.split(PART_SPLIT_RE)) {
    const part = raw.trim();
    const usd = USD_RE.exec(part);
    const minutes = MINUTES_RE.exec(part);
    if (usd && out.usd === undefined && Number(usd[1]) > 0) out.usd = Number(usd[1]);
    else if (minutes && out.minutes === undefined && Number(minutes[1]) > 0) out.minutes = Number(minutes[1]);
    else return { ok: false, error: `Budget part "${part}" must be a positive "$<amount>" or "<minutes> min", each at most once` };
  }
  return out;
}
