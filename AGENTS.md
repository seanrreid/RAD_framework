# Project Context

> Project conventions for every coding agent. Codex reads this file natively;
> Claude Code loads it through the `@AGENTS.md` import in `CLAUDE.md`.
> Fill in every section. Accurate AGENTS.md = fewer corrections.
> See `docs/architect-guide.md` for maintenance guidance.

---

## Project

**Name:**
**Description:**
**Status:**

---

## Stack

| Layer | Technology |
|-------|-----------|
| Backend | |
| Frontend | |
| Database | |
| Testing | |
| Package manager | |

---

## Project Structure

```
[describe your directory layout here]
```

---

## Commands

```bash
# Install


# Run (development)


# Run tests


# Run E2E tests

```

---

## Architecture Decisions

-
-

---

## Coding Conventions

- Every behavior change ships a test in the same commit — new scripts get a co-located `test-<name>.sh` fixture; harness changes extend `harness/test/*.test.js`; a task with no testable surface says so explicitly in its Validate field
- Intent-revealing names; magic values become named constants at the top of the file; comments state constraints, not narration (function length is enforced by `scripts/lint-function-length.mjs`)
- Never swallow errors: every catch/`|| true` either rethrows, exits non-zero, or logs the reason with context; fail-closed is the default at every gate or check boundary
- Edge cases are named in the task's Validate field before implementation (empty input, missing field, zero/negative, non-array) and each gets an explicit test case

---

## Testing Standards

-
-

---

## What the Agent Must Never Do

- Never commit secrets, tokens, or credentials
- Never assume a library exists — only use packages in the package file
- Never execute /rad-deliver without an `approved` event in `.agents/state/<feature>/events.jsonl` (the gate authority, appended by /rad-approve). The plan doc's `Status: approved` header is a display-only mirror, not the gate. Approval is checked by `rad deliver` and the gate, not by prose alone.
- Never read `.agents/plans/`, `.agents/research/` or `.agents/logs/` unless the task names them — completed specs describe past intent and can be mistaken for current requirements
-

---

## Known Constraints

-

---

## RAD Configuration

Authoritative config — platform, default branch, roles and the agent scope
map — lives in `.rad/config.yml`. Read it with:

```bash
node harness/cli.js config get <key>    # e.g. platform, default_branch, roles.architect
node harness/cli.js config validate
```

Never read config values from this file. The full reference is
[`docs/configuration.md`](docs/configuration.md): the `.rad/config.yml`
schema, the `rad config` command, every `RAD_*` environment variable, and the
approval, branch and PR-label rules.

Plans that edit `.rad/`, `harness/` or `scripts/` are always flagged for
architect review (self-protected paths; not configurable).

---

## Workflow

Plan → approve → deliver → review: `/rad-plan` (or `/rad-adopt`), then the
architect's `/rad-approve` (Gate 1), then `/rad-deliver` (Gate 2, opens the
deliver PR), then architect PR review. Optional upstream steps are
`/rad-research`, `/rad-design` and `/rad-epic-decompose`. Command names,
roles, flags and when to use each live in `docs/daily-workflow.md`; do not
infer them from this file.
