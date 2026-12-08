// Static spec lint (PRD R3, R4, R5, R29). Pure: takes a parseSpec() result, executes nothing.
// Every lint returns an array of failures {line, rule, message}; an empty array means clean.

const REQUIRED_SECTIONS = ['Intent', 'Non-goals', 'Scope', 'Rules', 'Edge cases', 'Checks', 'Done', 'Assumptions'];
const EDGE_CATEGORIES = ['empty', 'missing', 'zero', 'non-array'];
const FIRST_LINE = 1;

const RULE_ID_RE = /^R\d+$/;
const EDGE_ID_RE = /^E\d+$/;
const ALL_CITATION = 'all';

function fail(line, rule, message) {
  return { line: line > 0 ? line : FIRST_LINE, rule, message };
}

function sectionLine(parse, name) {
  const wanted = name.toLowerCase();
  const section = parse.sections.find((s) => s.name.toLowerCase() === wanted);
  return section ? section.line : FIRST_LINE;
}

function hasSection(parse, name) {
  const wanted = name.toLowerCase();
  return parse.sections.some((s) => s.name.toLowerCase() === wanted) || Boolean(parse.fields[name]);
}

function lintRequiredSections(parse) {
  return REQUIRED_SECTIONS.filter((name) => !hasSection(parse, name))
    .map((name) => fail(FIRST_LINE, 'R3', `missing required section: ${name}`));
}

function lintRuleIds(parse) {
  const failures = [];
  if (parse.rules.length === 0) failures.push(fail(sectionLine(parse, 'Rules'), 'R3', 'spec has zero rules'));
  const firstSeen = new Map();
  for (const rule of parse.rules) {
    if (firstSeen.has(rule.id)) {
      failures.push(fail(rule.line, 'R3', `duplicate rule ID ${rule.id} (first defined at line ${firstSeen.get(rule.id)})`));
    } else {
      firstSeen.set(rule.id, rule.line);
    }
  }
  return failures;
}

function lintRulesHaveChecks(parse) {
  const cited = new Set(parse.checks.flatMap((c) => c.cites));
  const seen = new Set();
  const failures = [];
  for (const rule of parse.rules) {
    if (seen.has(rule.id)) continue;
    seen.add(rule.id);
    if (!cited.has(rule.id)) failures.push(fail(rule.line, 'R3', `rule ${rule.id} has no check`));
  }
  return failures;
}

function citationProblem(cite, ruleIds, edgeIds) {
  if (cite === ALL_CITATION) return `cites [all], which is not accepted; cite rule IDs explicitly`;
  if (RULE_ID_RE.test(cite) && !ruleIds.has(cite)) return `cites unknown rule ${cite}`;
  if (EDGE_ID_RE.test(cite) && !edgeIds.has(cite)) return `cites unknown edge case ${cite}`;
  if (!RULE_ID_RE.test(cite) && !EDGE_ID_RE.test(cite)) return `cites unknown ID "${cite}"`;
  return null;
}

function lintCheckCitations(parse) {
  const ruleIds = new Set(parse.rules.map((r) => r.id));
  const edgeIds = new Set(parse.edgeCases.map((e) => e.id));
  const failures = [];
  for (const check of parse.checks) {
    for (const cite of check.cites) {
      const problem = citationProblem(cite, ruleIds, edgeIds);
      if (problem) failures.push(fail(check.line, 'R3', `check ${check.id} ${problem}`));
    }
    if (!check.cites.some((c) => ruleIds.has(c))) {
      failures.push(fail(check.line, 'R3', `check ${check.id} cites no existing rule`));
    }
  }
  return failures;
}

/** R3: required sections, unique rule IDs, at least one rule, every rule checked, every check cites a rule. */
export function lintStructure(parse) {
  if (!parse || parse.ok === false) return parse && parse.failures ? [...parse.failures] : [fail(FIRST_LINE, 'parse', 'no parse result')];
  return [
    ...lintRequiredSections(parse),
    ...lintRuleIds(parse),
    ...lintRulesHaveChecks(parse),
    ...lintCheckCitations(parse),
  ];
}

/** R4: every edge-case category is tagged on an edge case or explicitly N/A'd with a reason. */
export function lintCategories(parse) {
  if (!parse || parse.ok === false) return [];
  const line = sectionLine(parse, 'Edge cases');
  const failures = [];
  for (const category of EDGE_CATEGORIES) {
    if (parse.edgeCases.some((e) => e.category === category)) continue;
    const na = parse.naLines.find((n) => n.category === category);
    if (na && na.reason !== '') continue;
    const detail = na ? `its N/A {${category}} line has no reason` : `no tagged edge case and no "N/A {${category}}: <reason>" line`;
    failures.push(fail(na ? na.line : line, 'R4', `category {${category}}: ${detail}`));
  }
  return failures;
}
