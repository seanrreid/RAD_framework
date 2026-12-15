# Tell the draft session to write each file once
Intent: The maintainer wants the draft session's instructions to say that every file is written once, at its final path, and that no scratch or temporary files are ever created, because any extra file makes the draft out-of-bounds. Good means the prompt the session receives states this plainly and keeps all its existing instructions.
Non-goals:
- Does not change the bounds check or how out-of-bounds drafts are detected.
- Does not change the spec template or the session's tool set.
Scope: v3/prompt/draft.md
Deletes: none
Frozen: v3/test/draft-prompt-once.test.js
Budget: default
Assumptions:
- The draft session's instructions live in v3/prompt/draft.md, so that is the only file changed.
- The wording is checked by pattern, not exact text: "once", "final path", "scratch", "temporary", "extra file" and "out-of-bounds" must appear.
- The existing draft tests are not frozen here because they are unchanged by this work.
Credentials: none

## Rules
R1.  WHEN the draft prompt is built, THE prompt SHALL tell the session to write each file once, at its final path.
R2.  WHEN the draft prompt is built, THE prompt SHALL tell the session never to create scratch or temporary files.
R3.  WHEN the draft prompt is built, THE prompt SHALL state that any extra file makes the draft out-of-bounds.
R4.  WHEN the draft prompt is built, THE prompt SHALL keep its idea, spec and template placeholders and its existing rules, including never changing an existing file and the question protocol.

## Edge cases
N/A {empty}: the change is fixed prompt text; there is no input that can be empty.
N/A {missing}: the prompt file is part of the repository and is always present.
N/A {zero}: nothing in the change is counted.
N/A {non-array}: nothing in the change takes a list.

## Checks
C1  [R1,R2,R3,R4]: node --test v3/test/draft-prompt-once.test.js

## Done
The prompt file tells the draft session to write each file once at its final path, never to create scratch or temporary files, and why. node --test v3/test/draft-prompt-once.test.js passes, and the existing v3 draft tests still pass.
