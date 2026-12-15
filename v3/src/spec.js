// Spec parser for the RAD v3 spec format (see docs/rad-v3-prd.md, the real fixture).
// Pure and non-throwing: bad input yields a structured failure, never an exception.
// Duplicate IDs are retained so the linter can flag them.

const HEADER_FIELDS = [
  'Intent', 'Non-goals', 'Scope', 'Deletes', 'Frozen', 'Budget', 'Review budget', 'Edits-tests', 'Size',
  'Assumptions', 'Credentials',
];

const HEADER_RE = new RegExp(`^(${HEADER_FIELDS.join('|')}):[ \\t]*(.*)$`);
const SECTION_RE = /^##[ \t]+(.+?)\s*$/;
const SECTION_NOTE_RE = /\s+\(.*\)$/;
const RULE_RE = /^(R\d+)\.\s+(.*)$/;
const EDGE_RE = /^(E\d+)\.\s+(.*)$/;
const NA_RE = /^N\/A\s+\{([\w-]+)\}:\s*(.*)$/;
const CHECK_RE = /^(C\d+)\s+\[([^\]]*)\]:\s*(.*)$/;
const BASELINE_RE = /^\s+Baseline:\s*green\b[\s:,;-]*(.*)$/;
const TAG_RE = /^\{([\w-]+)\}\s*/;

/** All consecutive category tags at the very start of edge case text. */
function leadingTags(text) {
  const tags = [];
  let rest = text;
  for (let t = TAG_RE.exec(rest); t; t = TAG_RE.exec(rest)) {
    if (!tags.includes(t[1])) tags.push(t[1]);
    rest = rest.slice(t[0].length);
  }
  return tags;
}
const TRAILING_COMMENT_RE = /\s+#(\s.*)?$/;
const CONTINUATION_RE = /^\s+\S/;

function emptyParse() {
  return { ok: true, failures: [], fields: {}, sections: [], rules: [], edgeCases: [], naLines: [], checks: [] };
}

function failParse(message) {
  const parse = emptyParse();
  parse.ok = false;
  parse.failures.push({ line: 0, rule: 'parse', message });
  return parse;
}

function stripComment(text) {
  return text.replace(TRAILING_COMMENT_RE, '').trim();
}

function sectionKey(name) {
  return name.replace(SECTION_NOTE_RE, '').trim().toLowerCase();
}

function isHeaderStop(line) {
  return line.trim() === '' || line.startsWith('#') || HEADER_RE.test(line);
}

/** Header fields: `Name: value` lines before the first `##`; value lines continue until a stop line. */
function parseHeader(lines, end, parse) {
  for (let i = 0; i < end; i++) {
    const m = HEADER_RE.exec(lines[i]);
    if (!m) continue;
    const parts = [stripComment(m[2])];
    while (i + 1 < end && !isHeaderStop(lines[i + 1])) parts.push(lines[++i].trim());
    parse.fields[m[1]] = { value: parts.filter(Boolean).join('\n'), line: i + 1 - (parts.length - 1) };
  }
}

function addCheck(parse, m, lineNo) {
  const cites = m[2].split(',').map((s) => s.trim()).filter(Boolean);
  parse.checks.push({ id: m[1], cites, command: stripComment(m[3]), line: lineNo, baseline: null });
}

function addEdgeCase(parse, m, lineNo) {
  const tag = TAG_RE.exec(m[2]);
  parse.edgeCases.push({ id: m[1], text: m[2], category: tag ? tag[1] : null, categories: leadingTags(m[2]), line: lineNo });
}

/** Handle one body line inside the named section; returns the item it started (for continuation) or null. */
function parseBodyLine(key, line, lineNo, parse) {
  let m;
  if (key === 'rules' && (m = RULE_RE.exec(line))) {
    const item = { id: m[1], text: m[2], line: lineNo };
    parse.rules.push(item);
    return item;
  }
  if (key === 'edge cases') {
    if ((m = EDGE_RE.exec(line))) {
      addEdgeCase(parse, m, lineNo);
      return parse.edgeCases[parse.edgeCases.length - 1];
    }
    if ((m = NA_RE.exec(line))) {
      const item = { category: m[1], reason: m[2].trim(), line: lineNo };
      parse.naLines.push(item);
      return null;
    }
  }
  if (key === 'checks' && (m = CHECK_RE.exec(line))) {
    addCheck(parse, m, lineNo);
    return null;
  }
  return null;
}

function applyBaseline(parse, line) {
  const m = BASELINE_RE.exec(line);
  const check = parse.checks[parse.checks.length - 1];
  if (!m || !check) return false;
  check.baseline = { reason: stripComment(m[1]) };
  return true;
}

function parseSections(lines, parse) {
  let key = null;
  let current = null;
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const sec = SECTION_RE.exec(line);
    if (sec) {
      key = sectionKey(sec[1]);
      parse.sections.push({ name: sec[1].replace(SECTION_NOTE_RE, '').trim(), line: lineNo });
      current = null;
      return;
    }
    if (key === null) return;
    if (key === 'checks' && applyBaseline(parse, line)) return;
    if (current && CONTINUATION_RE.test(line)) {
      current.text += `\n${line.trim()}`;
      return;
    }
    current = parseBodyLine(key, line, lineNo, parse);
  });
}

/**
 * Parse spec text. Never throws.
 * @param {unknown} text
 * @returns {{ok:boolean, failures:Array<{line:number,rule:string,message:string}>, fields:object,
 *   sections:Array, rules:Array, edgeCases:Array, naLines:Array, checks:Array}}
 */
export function parseSpec(text) {
  if (typeof text !== 'string') return failParse(`spec must be a string, got ${typeof text}`);
  if (text.trim() === '') return failParse('spec is empty');
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const parse = emptyParse();
  const firstSection = lines.findIndex((l) => SECTION_RE.test(l));
  parseHeader(lines, firstSection === -1 ? lines.length : firstSection, parse);
  parseSections(lines, parse);
  return parse;
}
