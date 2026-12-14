---
name: rad
description: >
  Draft a RAD v3 spec and red tests from a one-line idea. Runs the draft
  command, relays its single question to the user, and reports the result.
  Drafting only; never approves, starts, runs or lands anything.
targets:
  claude: skill
  codex: skill
---

# /rad: draft a spec from one idea

The user's idea: {{args}}

Draft a spec and red tests for the idea above, using the draft command. Do nothing beyond drafting.

## Steps

### 1. Get the idea

If the idea above is empty (no idea was given), ask the user for one idea in a single line and stop. Do not run the command without an idea.

### 2. Run the draft

From the repository root, run `v3/bin/rad-run draft --idea "<the user's text>"`, quoting the text safely. Read the JSON it prints.

### 3. If the result is a question

The draft asks exactly one question. Put the question to the user word for word, exactly as returned. Do not answer it yourself and do not guess an answer. Wait for the user's reply, then run:

`v3/bin/rad-run draft --draft <id> --answer "<the user's reply>"`

using the `<id>` from the result. Do not ask any other question: there is one question, and no second or further question from you.

## Reporting each result

- `drafted`: give the spec path and the files written. Print any lint problems verbatim, in full. Say that the files are uncommitted in the working tree, for the maintainer to read.
- `out-of-bounds`: name the paths the draft tried to write outside its bounds. Nothing was copied.
- `exists`: name the paths that already exist. Nothing was overwritten.
- `second-question`: the draft asked a second question, which is refused. Say so, quote it as returned, and stop. Do not answer it.
- A stopped draft (`timeout`, `over-budget` and the like): say how it stopped and list the partial files left behind.

## Rules

- Drafting is all this skill does. Approving, starting, running and landing a spec are the maintainer's own steps, never the agent's. Do not do them, and do not offer to.
- Do not stage or save the drafted files in version control; leave them in the working tree.
- Do not answer the draft's question on the user's behalf.
