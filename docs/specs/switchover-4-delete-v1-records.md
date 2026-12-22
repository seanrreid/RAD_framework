# Switchover 4 of 4: delete v1's records and docs
Intent: What is left of RAD v1 is its paperwork: the plans, logs, event state, findings and research under .agents/, and the docs that explain how to use it. Agents that search the repository find them and can mistake them for current requirements. Everything stays reachable at the git tag rad-v1-final. Good means the tree holds only v3, its docs, and the reading notes that are not about operating v1, with no link pointing at a deleted file.
Non-goals:
- This will not delete the reading notes: docs/research/, docs/agentic-factory-checks/ and docs/references.md.
- This will not delete v3's own specs or milestone notes (docs/specs/, docs/rad-v3-*.md).
- This will not rewrite the opinions or findings in the reading notes, or edit CLAUDE.md.
- This will not change any code.
Scope: .agents/architecture/**, .agents/findings/**, .agents/findings.jsonl, .agents/logs/**, .agents/plans/**, .agents/playbooks/**, .agents/README.md, .agents/research/**, .agents/state/**, .skillevaluator/**, docs/acp-evaluation.md, docs/agent-hierarchy-audit.md, docs/apply-to-existing.md, docs/architect-guide.md, docs/candidate-playbook-critic-rubric.md, docs/configuration.md, docs/daily-workflow.md, docs/epic-decomposition.md, docs/evals.md, docs/framing-decisions.md, docs/harness-and-framework.md, docs/harness-state-store.md, docs/how-it-works.md, docs/invariants.md, docs/invariants.yaml, docs/maintaining-claude-md.md, docs/onboarding.md, docs/plan-approval-guide.md, docs/platform-support.md, docs/playbooks.md, docs/rad-cli.md, docs/rad-decisions.md, docs/rad-tool-portability.md, docs/rad-wave-contract.md, docs/wave-execution.md, README.md, AGENTS.md, docs/references.md, docs/research/**
Deletes: .agents/architecture/**, .agents/findings/**, .agents/findings.jsonl, .agents/logs/**, .agents/plans/**, .agents/playbooks/**, .agents/README.md, .agents/research/**, .agents/state/**, .skillevaluator/**, docs/acp-evaluation.md, docs/agent-hierarchy-audit.md, docs/apply-to-existing.md, docs/architect-guide.md, docs/candidate-playbook-critic-rubric.md, docs/configuration.md, docs/daily-workflow.md, docs/epic-decomposition.md, docs/evals.md, docs/framing-decisions.md, docs/harness-and-framework.md, docs/harness-state-store.md, docs/how-it-works.md, docs/invariants.md, docs/invariants.yaml, docs/maintaining-claude-md.md, docs/onboarding.md, docs/plan-approval-guide.md, docs/platform-support.md, docs/playbooks.md, docs/rad-cli.md, docs/rad-decisions.md, docs/rad-tool-portability.md, docs/rad-wave-contract.md, docs/wave-execution.md
Frozen: v3/test/v1-records-gone.test.js
Budget: default
Review budget: 650
Edits-tests: none
Assumptions:
- A deleted file counts as one reviewable line, and about 550 files go, hence the raised review budget.
- .skillevaluator/policy.yaml only sets a policy for v1's generated skills, so it goes too.
- In docs/references.md and docs/research/, a link to a deleted doc becomes plain text that keeps the doc's name. Nothing else in those sentences changes.
- docs/research/README.md and docs/references.md each gain one sentence near the top: they compare outside work with RAD v1, whose files are at the git tag rad-v1-final.
- In README.md two things change: the sentence saying a spec may raise its review budget now says only a normal spec may, up to the hard cap; and the closing line of "Where things are" about v1 records being removed is replaced by one naming the reading notes in docs/research/, docs/agentic-factory-checks/ and docs/references.md.
- In AGENTS.md only the bullet about approving and landing changes. The maintainer decided on 2026-12-22 that an agent may record an approval with rad-run approve, but only after the human has said yes to that spec in the conversation. Landing stays the human's own step, and an agent still never pushes.
Credentials: none

## Rules
R1.  THE repository SHALL contain no v1 record under .agents/ (only the /rad skill copy is left there) and no .skillevaluator/ policy.
R2.  THE docs directory SHALL contain only v3's documents, the specs, and the reading notes.
R3.  THE markdown files of the README, AGENTS.md, CLAUDE.md and docs/ SHALL contain no relative link to a file that does not exist.
R4.  THE README SHALL say that only a normal spec may raise its review budget, and SHALL NOT say that v1 records are still being removed.
R5.  THE reading notes SHALL say that the RAD they compare with is v1, at the tag rad-v1-final.
R6.  AGENTS.md SHALL let an agent run `rad-run approve` only after the human has said yes to that spec, and SHALL still forbid an agent to run `rad-run land` or to push.

## Edge cases
E1.  {missing} the /rad skill copy or the reading notes are deleted along with the records -> the check fails   (R1, R2)
E2.  {empty} a directory under .agents/ left behind with only ignored files -> not counted as a record   (R1)
N/A {zero}: nothing here takes a count.
N/A {non-array}: nothing here takes a list.

## Checks
C1  [R1,E1,E2]: node --test --test-name-pattern="\[R1\]" v3/test/v1-records-gone.test.js
C2  [R2,E1]: node --test --test-name-pattern="\[R2\]" v3/test/v1-records-gone.test.js
C3  [R3]: node --test --test-name-pattern="\[R3\]" v3/test/v1-records-gone.test.js
C4  [R4]: node --test --test-name-pattern="\[R4\]" v3/test/v1-records-gone.test.js
C5  [R5]: node --test --test-name-pattern="\[R5\]" v3/test/v1-records-gone.test.js
C6  [R6]: node --test --test-name-pattern="\[R6\]" v3/test/v1-records-gone.test.js

## Done
All checks pass, and the whole of v3/test/ passes.
