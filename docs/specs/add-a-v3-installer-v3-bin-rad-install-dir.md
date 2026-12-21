# Add a v3 installer, v3/bin/rad-install --dir <target>
Intent: The maintainer wants to install v3 into another git repository with one command, so that repository can draft specs with /rad. The installer copies v3's runtime into <target>/.rad/v3/, writes a /rad skill that drafts with the installed copy, and records what it wrote so a later run can upgrade safely. Good means: the installed copy is byte-identical to the source, an upgrade never destroys local edits, and the target is otherwise left exactly as it was (no commits, no staging, none of the target's code run).
Non-goals:
- Does not install test/ or any test helper.
- Does not commit, stage or push anything in the target.
- Does not run the target's code, hooks or scripts, and does not run the installed copy.
- Does not read, create or change <target>/.rad/check-setup.json.
- Does not merge local edits into an upgrade; it refuses instead.
- Does not uninstall.
Scope: v3/bin/rad-install, v3/src/**
Deletes: none
Frozen: v3/test/rad-install.test.js, v3/test/helpers/gitrepo.js
Budget: default
Assumptions:
- The manifest is JSON of the form {"sourceCommit": "<40-hex sha of the source repository HEAD>", "files": {"<path relative to the target root>": "<sha256 hex>"}}. It lists every installed file including the skill, but not itself.
- The source commit is the HEAD of the repository that holds the installer; the files copied are the working-tree files, so uncommitted source changes are installed as they are.
- The RAD repository itself means the repository containing the running installer; a target is refused when it resolves (symlinks followed) to the same directory.
- --dir must be the top level of a git working tree; a subdirectory of one is refused as not a git repository.
- A repository with no commits is a valid target.
- A path the installer would write that already holds a file not recorded in the manifest counts as a file the installer did not write, whether or not a manifest exists. This covers the skill path and every runtime path.
- A recorded file that was deleted locally counts as edited: the upgrade is refused and the file is named.
- On upgrade, an unmodified recorded file that v3 no longer ships is removed; files in .rad/v3/ that are not in the manifest and are not written by the installer are left alone.
- A manifest that is unreadable, not JSON, or whose files entry is not an object of path to hash refuses the run, naming installed.json.
- Refusals exit non-zero and print each offending path (or the reason) on stdout or stderr; success exits zero.
- Executable bits on installed files are preserved.
- Exact skill wording is free as long as it keeps the steps and rules of this repository's /rad skill with the installed paths.
Credentials: none

## Rules
R1.  WHEN run with --dir naming a git repository, THE installer SHALL write every file under v3/bin, v3/src, v3/prompt and v3/templates, plus v3/gate.config.json, v3/run.config.json and v3/package.json, into <target>/.rad/v3/ byte for byte with the same relative layout, keep executable files executable, and never write anything from v3/test.
R2.  WHEN it installs, THE installer SHALL write <target>/.claude/skills/rad/SKILL.md, a skill named rad that takes the user's idea and drafts with .rad/v3/bin/rad-run, carries the same steps and rules as this repository's /rad skill, refers to the installed copy in every path it names, and runs its commands from the repository root without cd.
R3.  WHEN it installs, THE installer SHALL write <target>/.rad/v3/installed.json recording the source commit and the sha256 of every installed file, the skill included.
R4.  WHEN run again on a target it installed into, THE installer SHALL replace every recorded file whose sha256 still matches the manifest, remove recorded files v3 no longer ships, leave unrecorded files alone, and refresh the manifest.
R5.  IF any recorded file was edited or deleted locally, or any path the installer would write (the skill path included) holds a file the manifest does not record, THEN THE installer SHALL refuse, exit non-zero, name every such file, and change nothing.
R6.  IF the manifest is unreadable, is not JSON, or does not map file paths to hashes, THEN THE installer SHALL refuse, name installed.json, and change nothing.
R7.  IF the target is not the top level of a git repository (including a missing, nonexistent or empty --dir), THEN THE installer SHALL refuse with a message saying so (or showing usage for a missing --dir), exit non-zero, and create nothing.
R8.  IF the target is the RAD repository itself, THEN THE installer SHALL refuse with a message saying so and change nothing.
R9.  THE installer SHALL write nothing in the target other than the installed runtime, installed.json and the skill, SHALL NOT commit, stage or run any git hook or any of the target's code, and SHALL NOT touch .rad/check-setup.json.

## Edge cases
E1.  {empty} A git repository with no commits -> installs normally.   (R7)
E2.  {empty} --dir "" -> refused, usage mentions --dir.   (R7)
E3.  {missing} No --dir at all -> refused, usage mentions --dir.   (R7)
E4.  {missing} --dir naming a directory that does not exist -> refused, directory not created.   (R7)
E5.  {missing} A recorded installed file deleted locally -> upgrade refused, the file named, nothing changed.   (R5)
E6.  {missing} No manifest but a file already at a runtime path -> refused, the file named, nothing written.   (R5)
E7.  {non-array} {non-object} A manifest whose files entry is an array -> refused, installed.json named, nothing changed.   (R6)
N/A {zero}: the installer takes no count, size or numeric input.

## Checks
C1  [R1,R2,R3,R4,R5,R6,R7,R8,R9,E1,E2,E3,E4,E5,E6,E7]: node --test v3/test/rad-install.test.js

## Done
node --test v3/test/rad-install.test.js passes, and installing into a scratch git repository twice leaves a .rad/v3/ copy and a .claude/skills/rad/SKILL.md that match installed.json, with the scratch repository's history, index and .rad/check-setup.json unchanged.
