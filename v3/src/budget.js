// Review budget resolution (M2 R5; PRD R33).

const SIZES = ['small', 'normal'];
const POSITIVE_INT_RE = /^[1-9]\d*$/;

/**
 * The budget in force: the spec's `Review budget:` value, or the size default from config.
 * @param {{ size: 'small'|'normal', value?: string, config: {reviewBudget: Record<string, number>} }} opts
 * @returns {number}
 */
export function resolveBudget({ size, value, config }) {
  if (!SIZES.includes(size)) throw new Error(`resolveBudget: size must be one of ${SIZES.join(', ')}, got ${size}`);
  const raw = typeof value === 'string' ? value.trim() : '';
  if (value === undefined || raw.toLowerCase() === 'default') return config.reviewBudget[size];
  if (!POSITIVE_INT_RE.test(raw)) throw new Error(`resolveBudget: "${raw}" is not "default" or a positive integer`);
  return Number(raw);
}
