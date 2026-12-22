# RAD

![Rad Logo](./assets/rad_logo.png)

## What RAD is

RAD turns a one-line idea into a reviewed change on `main` with two human touchpoints: you approve a
spec, and you land the result. Everything in between is automated and checked.

You write the idea. A model drafts a spec: the rules, the edge cases, and checks (frozen tests) that
must pass. You read and approve the spec. One model session then builds the change freely against
those checks. A gate that uses no model decides whether it is done. What reaches you is bounded in
size and arrives with its evidence and the session's decision log attached.

RAD v3 follows the approach in the Freehand paper (arXiv 2612.02442): put the determinism in the
spec, not in the process, and let a strong model work without being steered step by step.
RAD v1 is gone from this branch; it is at the git tag `rad-v1-final`.

## How a change flows

1. **Draft.** In Claude Code, run `/rad "one-line idea"`. It writes a spec in `docs/specs/` and red
   tests (tests that fail until the work is done). It asks at most one question. Commit the spec and
   its tests as one snapshot commit, and do not push it.
2. **Approve.** `.rad/v3/bin/rad-run approve --spec docs/specs/<spec>.md` records your approval of
   exactly that spec. Small specs need no approval; normal ones do. Size is computed from the spec's
   Scope, never declared by hand.
3. **Start.** `rad-run start --spec docs/specs/<spec>.md` makes a private run workspace and branch.
4. **Run.** `rad-run run --spec docs/specs/<spec>.md --prompt-file <task.txt> --run <run-id>`
   runs one model session, then the end gate. If the gate fails, the failure is fed back to the same
   session, up to two retries.
5. **Land.** `rad-run land --spec docs/specs/<spec>.md --run <run-id>` pushes one squashed commit
   to `main`, whose message is the delivery evidence. There are no pull requests. Nothing reaches
   `main` except through this command, which only you run.

In a RAD_framework checkout the same commands are under `v3/bin/`. `rad-run discard` drops a
delivered run you do not want, and `rad-run queue` lists runs waiting to be landed.

## What the end gate checks

The gate runs after the session, without a model:

- Frozen files (the spec's tests) are restored first; any tampering is recorded.
- Every check in the spec runs once, with a scrubbed environment and no credentials, and must pass.
- Every changed file must be inside the spec's Scope; deleted files must be listed under `Deletes:`;
  the diff must not be empty.
- The change must fit the review budget.
- Signs of weakened checks are flagged: edits to existing tests, added skip or only markers, lint
  suppressions, lowered thresholds. They fail the gate unless the spec lists the test under
  `Edits-tests:`.
- The session must have left a decision log.

## Limits a human sets

- **Review budget:** the most reviewable lines a change may have (added plus deleted, not counting
  tests the model added, lockfiles, or generated code). Defaults in `v3/gate.config.json`: 100 for
  small, 400 for normal, and a hard cap of 1000. A spec may lower its budget. Only a normal spec may raise it, up to the hard cap.
- **Run ceilings:** money and time per run, in `v3/run.config.json`. Small: $1 and 15 minutes.
  Normal: $3 and 45 minutes. Hard cap: $10 and 90 minutes. Drafting has its own ceiling, $2 and 15 minutes.
- **Review queue:** at most 2 delivered runs may wait to be landed or discarded. A new run is
  refused until you clear one.

## Installing into another repository

```bash
v3/bin/rad-install --dir /path/to/repo
```

This copies RAD's runtime to `.rad/v3/` and the `/rad` skill to `.claude/skills/rad/` in the target.
It needs Node 18 or newer and the Claude Code CLI. See the [install guide](docs/rad-v3-install.md)
for requirements, check setup, upgrading and moving a repository off v1.

## Where things are

- `v3/`: RAD itself. `bin/` has the commands, `src/` the code, `prompt/` the model prompts,
  `test/` the tests.
- `.rad/skills/rad/SKILL.md`: the source of the `/rad` skill.
- `docs/specs/`: the approved specs, one per change.
- [`docs/rad-v3-prd.md`](docs/rad-v3-prd.md): the product spec, with every rule and its history.
- [`docs/rad-v3-install.md`](docs/rad-v3-install.md): installing and upgrading.
- [`AGENTS.md`](AGENTS.md): conventions for anyone, human or agent, changing this repository.

The reading notes are in `docs/research/`, `docs/agentic-factory-checks/` and `docs/references.md`.

## Credits

- Dex Horthy: [Advanced Context Engineering](https://youtu.be/rmvDxxNubIg) and [12-Factor Agents](https://www.youtube.com/watch?v=8kMaTybvDUw)
- Freehand, arXiv 2612.02442: the source of v3's approach

## License

RAD is open source under the [MIT License](./LICENSE). Use it, fork it, build on
it, commercially or otherwise. The only requirement is that the copyright notice
and license text travel with substantial copies.
