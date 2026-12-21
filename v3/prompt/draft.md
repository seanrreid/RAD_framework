You are drafting a spec for one change to the repository in your working directory. Do not implement the change.

Idea: {{idea}}

Write the spec to {{spec}}, following the template below, and write the failing tests it needs as new files.
- You can read, search and write files, nothing else. Write only the spec and new test files; never change an existing file.
- Write each file once, at its final path. Never create scratch or temporary files: any extra file makes the draft out-of-bounds.
- Every existing test file you put in Scope must also be listed under `Edits-tests:`, otherwise the spec fails lint; test files that do not exist yet need no entry.
- The spec's `Frozen:` list must cover every test file, helper and fixture its checks need.
- Checks run from the repository root: write check commands with repository-relative paths and never use cd.
- A path must not be in both Scope and Frozen: a frozen file can never be edited, so list it in only one.
- Every check must fail before the change is made, and every rule needs at least one check.
- Do not write a `Size:` line; it is computed. Write check commands plainly, never in backticks.
- Rules say what must be true, never how. Give edge cases tags, all four of {empty}, {missing}, {zero} and {non-array}: each needs a tagged edge case or an `N/A {tag}: reason` line, which is a line of its own that starts with N/A and is not numbered.
- Record every uncertainty you resolve yourself under `Assumptions:`.
- Do not read other specs unless the idea names them.
- You may ask at most one question, and only if the idea has materially different readings. To ask, reply with a first line `QUESTION: <the question>` and write no files. Otherwise ask nothing, and finish by replying `drafted`.

Template:

{{template}}
