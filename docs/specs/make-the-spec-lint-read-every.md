# Make the spec lint read every category tag on an edge case line
Intent: An edge case line may carry several category tags in a row, such as {missing} {non-array}. The category lint must count the line for every one of those categories, not only the first, so authors are not forced to split one case into several lines or add N/A lines for categories already covered. Good means the lint reports a category as uncovered only when no edge case line carries it as a leading tag and no N/A line with a reason covers it.
Non-goals:
- Does not change which categories exist or how N/A lines are handled.
- Does not change any other lint, the spec template, or the draft prompt.
- Does not require tags to be in any particular order.
Scope: v3/src/lint-static.js, v3/src/spec.js
Deletes: none
Frozen: v3/test/lint-multi-tag.test.js
Budget: default
Assumptions:
- Only tags at the very start of the edge case text, separated by whitespace, count; a tag-like word later in the sentence does not.
- The existing single category field on a parsed edge case keeps its current meaning (the first tag), so existing parser consumers and tests are unaffected; how the lint obtains the other tags is left to the implementer.
- Duplicate tags on one line count once and are not an error.
- Unknown tags on a line are ignored by the category lint, as they are today.
- The existing tests in v3/test/static.test.js and v3/test/spec.test.js stay valid and are not changed.
Credentials: none

## Rules
R1. WHEN an edge case line begins with one or more consecutive category tags, THE category lint SHALL treat that edge case as covering every one of those categories and no other: a tag-like word later in the text covers nothing, and a category carried by no leading tag on any line and by no N/A line with a reason SHALL still be reported as uncovered.

## Edge cases
E1.  An edge case line with no tag, or with a tag-like word only later in its text, covers no category from that word -> the categories are still reported   (R1)
E2.  A line tagged {empty} {zero} with no coverage for missing or non-array -> exactly {missing} and {non-array} are reported   (R1)
E3.  A line tagged {zero} {non-array}, or {empty} {zero} {missing} -> every tag on it counts, no failure for those categories   (R1)
E4.  A line tagged {missing} {non-array} plus N/A lines for the other two -> no category failures   (R1)
N/A {empty}: the input is spec text; the empty cases that matter (a line with no tag, no lines tagged at all) are E1 and E2.
N/A {missing}: no input to the lint can be absent; a category absent from every line is E2.
N/A {zero}: nothing in the change is counted.
N/A {non-array}: the lint's input is always a parsed spec; nothing here takes a list from outside.

## Checks   (frozen at the run snapshot)
C1  [R1,E1,E2,E3,E4]: node --test v3/test/lint-multi-tag.test.js

## Done
node --test v3/test/lint-multi-tag.test.js passes and the existing v3 tests still pass, so a line tagged {missing} {non-array} satisfies both categories.
