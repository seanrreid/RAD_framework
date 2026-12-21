# Let claudePath in the run config start with ~/
Intent: The maintainer wants claudePath in the run config to accept a leading ~/ that expands to the user's home directory, the same way runsRoot already does, so the shipped config can point at ~/.local/bin/claude. The Homebrew claude at /opt/homebrew/bin/claude was removed, so every run now fails at launch. Good means a run launches with the expanded path, and a claudePath that does not resolve to an executable file is still refused at load time, naming claudePath.
Non-goals:
- No search of PATH, no fallback to another location, and no expansion of environment variables.
- No change to how runsRoot is expanded or validated.
- No install or check of claude on this machine.
Scope: v3/src/run-config.js, v3/run.config.json, v3/test/runconfig.test.js
Deletes: none
Frozen: v3/test/claudepath-tilde.test.js
Budget: default
Edits-tests: v3/test/runconfig.test.js
Assumptions:
- Only a leading "~/" is expanded. A bare "~", "~user/..." and relative paths stay refused, as relative paths are today.
- The loaders return the expanded absolute path in claudePath, because the launcher and drafting use the returned value as the command to run.
- Both loadRunConfig and loadDraftConfig are covered, since both validate claudePath. loadQueueCap and loadRunsRoot do not read it and stay as they are.
- "Executable file" keeps its current meaning: the path exists, is a regular file and has the execute permission, checked after expansion.
- The shipped config must not require claude to exist on the machine that runs the tests, so the shipped-file check reads the file's text and does not load it.
- The existing test v3/test/runconfig.test.js asserts that the shipped claudePath starts with "/". That assertion contradicts the requested config value, so it is in Scope and the implementer must relax it to allow a leading "~/". It is not frozen and not changed by this draft.
- The home directory is whatever os.homedir() reports at load time, which is what runsRoot uses.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN the run config's claudePath starts with "~/" and the expanded path is an executable file, THE loaders loadRunConfig and loadDraftConfig SHALL load the config and return claudePath as that expanded absolute path; an absolute claudePath SHALL be returned unchanged.
R2.  WHEN the run config's claudePath is absent, is not a string, is empty, or its expanded path is not an executable file (missing, a directory, or without execute permission), THE loaders SHALL fail with an error that names claudePath.
R3.  WHEN claudePath is a relative path, a bare "~", or begins with "~" followed by a user name, THE loaders SHALL fail with an error that names claudePath.
R4.  THE shipped v3/run.config.json SHALL set claudePath to "~/.local/bin/claude".

## Edge cases   (input -> expected, each tied to a rule)
E1.  {empty} claudePath is "" or "~/" (which expands to the home directory itself) -> load fails naming claudePath   (R2)
E2.  {missing} claudePath key absent, or "~/.local/bin/no-such-claude" with no file behind it -> load fails naming claudePath   (R2)
E3.  claudePath "~/..." expands to a directory, or to a file without execute permission -> load fails naming claudePath   (R2)
E4.  {non-array} claudePath is an array such as ["~/.local/bin/claude"], an object, a number or null -> load fails naming claudePath   (R2)
E5.  claudePath is "~", "~me/.local/bin/claude", "claude" or "./claude" -> load fails naming claudePath   (R3)
N/A {zero}: claudePath is a path string and has no numeric quantity that could be zero.

## Checks   (frozen at the run snapshot)
C1  [R1,R2,R3,R4,E1,E2,E3,E4,E5]: node --test v3/test/claudepath-tilde.test.js

## Done
node --test v3/test/claudepath-tilde.test.js passes, the full suite (node --test v3/test/) passes with the one shipped-config assertion in v3/test/runconfig.test.js relaxed to allow a leading "~/", and v3/run.config.json names ~/.local/bin/claude.
