// Builds a spec text that is lint-clean by default, so each test varies one thing.

const CATEGORY_LINES = [
  'E1.  {empty} empty input -> usage error                         (R1)',
  'E2.  {missing} missing field -> named failure                   (R1)',
  'E3.  {zero} zero items -> no-op                                 (R1)',
  'E4.  {non-array} a string where a list belongs -> rejected      (R1)',
];

/**
 * @param {object} [o]
 * @param {string} [o.scope]        Scope field value
 * @param {string} [o.frozen]       Frozen field value
 * @param {string} [o.deletes]      Deletes field value
 * @param {string} [o.budget]       value of `Budget:` (default 'default')
 * @param {string} [o.reviewBudget] value of `Review budget:`; undefined omits the line, '' leaves it empty
 * @param {string} [o.editsTests]   value of `Edits-tests:`; undefined omits the line
 * @param {string} [o.size]         value of `Size:`; undefined omits the line
 * @param {string[]} [o.checks]     check commands, numbered C1..Cn
 * @param {string} [o.citeRule]     rule every check cites (default R1; use a missing id to break lint)
 */
export function specText({
  scope = 'src/**', frozen = 'frozen/**', deletes = 'none', budget = 'default', reviewBudget, editsTests, size,
  checks = ['node frozen/ok.js'], citeRule = 'R1',
} = {}) {
  const header = [
    'Intent: fixture spec for the M2 gate tests',
    'Non-goals:',
    '- none',
    `Scope: ${scope}`,
    `Deletes: ${deletes}`,
    `Frozen: ${frozen}`,
    `Budget: ${budget}`,
  ];
  if (reviewBudget !== undefined) header.push(`Review budget: ${reviewBudget}`.trimEnd());
  if (editsTests !== undefined) header.push(`Edits-tests: ${editsTests}`);
  if (size !== undefined) header.push(`Size: ${size}`);
  header.push('Assumptions: none', 'Credentials: none');
  const body = [
    '## Rules   (what must be true, never how)',
    'R1.  WHEN the fixture runs THE system SHALL behave.',
    '',
    '## Edge cases   (input -> expected, each tied to a rule)',
    ...CATEGORY_LINES,
    '',
    '## Checks',
    ...checks.map((command, i) => `C${i + 1}  [${citeRule},E1]: ${command}`),
    '',
    '## Done',
    'All checks pass.',
    '',
  ];
  return [...header, '', ...body].join('\n');
}
