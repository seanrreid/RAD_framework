# Stop the installed /rad skill drifting from the real one
Intent: The /rad skill that rad-install puts into a target repository must always match this repository's skill source, .rad/skills/rad/SKILL.md. Today v3/src/install.js carries its own embedded copy of the skill, which can silently diverge from the source. Good means the installer builds the installed skill from the source at install time, pointing every v3/bin/ path at the installed runtime (.rad/v3/bin/), and refuses to install at all when the source skill is not there.
Non-goals:
- This will not change how the runtime files, the manifest format or the refusal rules for edited files work.
- This will not install the Codex copy of the skill or any skill other than /rad.
- This will not change the skill source or the generated copies in .claude/skills and .agents/skills of this repository.
Scope: v3/src/**
Deletes: none
Frozen: v3/test/rad-install-skill-source.test.js, v3/test/helpers/gitrepo.js
Budget: default
Assumptions:
- The source is read from the repository the installer itself lives in (the parent of v3/), not from the target.
- The installed file is a Claude skill, as the Claude generator would write it: frontmatter keeps only name and description (description folded onto one line), the targets block is dropped, and the {{args}} token becomes $ARGUMENTS. The idea is silent on this, but the source cannot be installed as is, and the existing install tests already require $ARGUMENTS and a one-line description.
- A path already written as .rad/v3/bin/ is not prefixed a second time.
- An empty source file, or a source path that is a directory, counts as a missing source.
- A failure for a missing source names the path .rad/skills/rad/SKILL.md and exits non-zero, also when an earlier install exists in the target.
- The manifest keeps recording the sha256 of the skill as built, so edit detection and upgrades work as before.
- No Codex or other generated output is touched; only .claude/skills/rad/SKILL.md in the target is built from the source.
Credentials: none

## Rules
R1.  WHEN rad-install installs into a target, THE installer SHALL write .claude/skills/rad/SKILL.md in the target with the body of the .rad/skills/rad/SKILL.md of the repository it runs from, and SHALL NOT use skill text kept inside the installer.
R2.  WHEN the source skill mentions a v3/bin/ path, THE installed skill SHALL name that path as .rad/v3/bin/ instead, every occurrence once, and SHALL leave all other text unchanged.
R3.  THE installed skill SHALL be a Claude skill: frontmatter with only name and a one-line description taken from the source, no targets, and the {{args}} token replaced by $ARGUMENTS.
R4.  WHEN the source skill is missing or unusable, THE installer SHALL exit non-zero, name .rad/skills/rad/SKILL.md, and change nothing in the target.
R5.  THE manifest SHALL record the hash of the skill as built, and WHEN the source changes, THE next install SHALL upgrade the installed skill to match, while an install from an unchanged source changes nothing.

## Edge cases
E1.  {missing} the source skill file does not exist -> install fails, source path named, target unchanged   (R4)
E2.  {missing} the source path is a directory -> install fails, target unchanged   (R4)
E3.  {empty} the source skill file is empty -> install fails, source path named, target unchanged   (R4)
E4.  {missing} the source is removed after a good install and install is run again -> fails, target unchanged   (R4)
E5.  {zero} the source has no v3/bin/ path -> installs, body unchanged apart from the args token   (R2)
N/A {non-array}: the installer takes no list-valued input; the source is a single text file.

## Checks
C1  [R1]: node --test --test-name-pattern="\[R1\]" v3/test/rad-install-skill-source.test.js
C2  [R2,E5]: node --test --test-name-pattern="\[R2\]" v3/test/rad-install-skill-source.test.js
C3  [R3]: node --test --test-name-pattern="\[R3\]" v3/test/rad-install-skill-source.test.js
C4  [R4,E1,E2,E3,E4]: node --test --test-name-pattern="\[R4\]" v3/test/rad-install-skill-source.test.js
C5  [R5]: node --test --test-name-pattern="\[R5\]" v3/test/rad-install-skill-source.test.js

## Done
All of v3/test/rad-install-skill-source.test.js passes, and the existing v3/test/rad-install.test.js and v3/test/rad-install-remove-v1.test.js still pass. v3/src/install.js no longer contains the skill text, and installing into a scratch repository yields a skill whose body matches .rad/skills/rad/SKILL.md with v3/bin/ paths rewritten to .rad/v3/bin/.
