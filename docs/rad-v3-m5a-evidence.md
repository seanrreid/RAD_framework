# RAD v3 M5a: the delivery evidence
Size: normal   # computed: Scope uses a wildcard (v3/src/**)

Intent: The maintainer wants a delivered run to arrive with its evidence attached, in a fixed order, so a review
takes minutes and a summary never replaces what it summarises (PRD R20, R38). When the end gate passes, the run
leaves `evidence.md` beside its report: the intent from the spec, the session's decision log word for word, anything
suspicious the gate found (tampering, declared check-weakening), the diff size against the cap, then the rule-to-check
trace matrix, the check results, and what the run cost and how many attempts it took. The same text becomes the
body of the landing commit in the next milestone (`rad land`, M5b), so it is plain markdown with no timestamps or
random values: the same inputs give the same bytes. "Good" = a reviewer can read one file top to bottom and know
what was asked, what the model decided, what looked odd, how big it is, whether every rule is covered by a passing
check, and what it cost; and nothing in it can be spoofed by the contents of the decision log.

Non-goals:
- `rad land`, the commit message and the push (PRD R39; M5b).
- The `/rad` command and the drafting step (PRD R1, R24-R26, R31; M5c).
- Evidence for runs that stop without delivering. They have `report.json` already; PRD R20 asks for evidence on
  delivery only.
- Judging whether the decisions are right, or summarising them. The log goes in verbatim (PRD R38).
- Any change to the gate, the retry loop or the event shapes, except the model added to each attempt's entry in
  the report so the evidence can show it.
- Any edit to harness/, scripts/, .rad/ or .claude/.

Scope: v3/src/**
Deletes: none
Frozen: v3/test/**
Budget: default
Assumptions:
- Module names, function signatures and JSON shapes are fixed by the frozen tests in v3/test/, which are the
  contract; the Rules describe behaviour, the tests pin the names.
- The evidence is built from values the loop already holds when the gate passes: the parsed spec, the final gate
  result (checks, tamper, findings, reviewable lines, cap), the decision log, the per-attempt entries and the
  run's spend. A pure function builds the text; the loop writes it.
- "Trace matrix" rows are the spec's rules in spec order. A check supports a rule when its citation list names the
  rule; an edge case is listed for a rule when a check supporting the rule also cites it.
- The decision log is shown inside a code fence long enough that nothing in the log can close it, so headings or
  fences inside the log cannot change the structure of the evidence.
- Cost is the session's cumulative dollars at the end (PRD Q11); a session killed without a result has none, and the
  evidence says `unknown` instead of `0`.
- Table cells are single-line: pipes and line breaks in rule text, commands and reasons are escaped.
Credentials: none

## Rules   (what must be true, never how)
R1.  THE evidence builder SHALL return markdown with exactly these second-level sections, in this order: Intent,
     Decision log, Findings, Review size, Trace matrix, Check results, Spend and attempts. A first-level title
     naming the run SHALL come before them and nothing else.
R2.  THE Intent section SHALL hold the spec's Intent text unchanged. IF the spec has no Intent THEN building SHALL fail.
R3.  THE Decision log section SHALL hold the log's text byte for byte inside a fenced block whose fence is longer than
     any run of backticks in the log (at least three). IF the log is missing, empty or only whitespace THEN
     building SHALL fail.
R4.  THE Findings section SHALL list every tamper entry (kind and path) and every declared weakening finding (signal,
     path and line where known) the final gate reported, and SHALL say `none` when there are neither.
R5.  THE Review size section SHALL state the reviewable lines and the cap in force, and the spec's computed size.
R6.  THE Trace matrix SHALL have one row per rule of the spec, in spec order, naming the rule, its text, the checks
     whose citations name it, the edge cases those checks cite, and a result: `pass` when every such check exited
     zero in the final gate run, `FAIL` when any did not, and `no check` when none cite the rule.
R7.  THE Check results section SHALL list every check of the spec with its command and its exit code from the final
     gate run.
R8.  THE Spend and attempts section SHALL state the dollars (or `unknown`), the tokens by kind, the time since the run
     started, the number of attempts, and for each attempt its outcome, whether it passed, its reviewable lines, its
     failure reasons and its model.
R9.  THE builder SHALL be deterministic: the same input gives the same text, and the text holds no clock time and no
     random value. Pipes and line breaks inside table cells SHALL be escaped so each row stays on one line.
R10. WHEN a run ends `delivered` THE loop SHALL write the evidence to `evidence.md` in the run directory BEFORE it
     appends the `run-end` event, and `report.json` SHALL then name that path as `evidence`. WHEN a run ends any other
     way THE loop SHALL write no evidence file. IF building fails THEN the run SHALL end with the result `error` as
     for any unexpected failure.
R11. EACH entry of the report's attempts list SHALL also carry the model of that attempt (null when no session ran).

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} the decision log is empty or whitespace-only -> building fails                                       (R3)
E2.  {missing} the spec has no Intent -> building fails; a rule that no check cites -> its row says `no check`    (R2, R6)
E3.  {zero} no tamper and no findings -> Findings says `none`; zero dollars -> shown as zero, not `unknown`       (R4, R8)
E4.  {non-array} the gate result's `checks` or `tamper` is not an array -> building fails with an error           (R6, R7)
E5.  the sections are exactly the seven, in order, and a decision log containing `## Findings` does not add or
     move one                                                                                                    (R1, R3)
E6.  a decision log containing a run of five backticks -> the fence is longer than five and the log is intact     (R3)
E7.  a decision log with trailing spaces, tabs and blank lines -> returned byte for byte                          (R3)
E8.  a tamper entry and a declared weakening finding -> both listed with their paths                              (R4)
E9.  `reviewable lines` and the cap appear, and the size `normal` or `small` follows the spec                     (R5)
E10. a rule cited by two checks, one failing -> `FAIL`; both passing -> `pass`; the cited edge cases are listed   (R6)
E11. rule text and commands containing `|` or a line break -> escaped, one line per row                           (R6, R7, R9)
E12. every check appears in Check results with its exit code, passing or not                                      (R7)
E13. unknown cost -> `unknown`; a three-attempt run lists three attempts with outcome, pass, lines, reasons, model (R8)
E14. the same input twice -> identical text                                                                       (R9)
E15. a run delivered through the loop -> `evidence.md` exists with the seven sections, the run id, the model's own
     log and a passing matrix, and `report.json` names it (the elapsed time is not reproducible, so bytes are not
     compared)                                                                                                   (R10)
E16. a run that ends blocked, retries-exhausted or any non-delivered result -> no `evidence.md`                    (R10)
E17. the evidence file exists before the `run-end` event is appended                                              (R10)
E18. a retry run: the evidence shows both attempts, the first failed and the second passed, and the matrix and
     check results are those of the passing attempt                                                              (R6, R7, R8)
E19. the report's attempts entries carry `model`                                                                  (R11)

## Checks   (frozen at the run snapshot; the model may add tests, never edit or delete Frozen files)
Test titles carry rule/edge tags, e.g. `test('[R3][E6] a longer fence protects a log with backticks', ...)`.
C1  [R1,R2,E2,E5]: node --test --test-name-pattern='\[R1\]|\[R2\]' v3/test/
C2  [R3,E1,E6,E7]: node --test --test-name-pattern='\[R3\]' v3/test/
C3  [R4,R5,E3,E8,E9]: node --test --test-name-pattern='\[R4\]|\[R5\]' v3/test/
C4  [R6,R7,E4,E10,E11,E12]: node --test --test-name-pattern='\[R6\]|\[R7\]' v3/test/
C5  [R8,R9,E13,E14]: node --test --test-name-pattern='\[R8\]|\[R9\]' v3/test/
C6  [R10,R11,E15,E16,E17,E18,E19]: node --test --test-name-pattern='\[R10\]|\[R11\]' v3/test/

## Done
All checks pass. Scope clean. No frozen file modified. This spec lints clean under v3's own lint. The M2 gate passes
on this delivery within the review budget. One real `rad-run run` in a scratch repository ends `delivered` and leaves
an `evidence.md` whose sections are in the order of R1, whose decision log is the one the model wrote, and whose
trace matrix shows every rule passing; the evidence reads top to bottom without needing any other file.
