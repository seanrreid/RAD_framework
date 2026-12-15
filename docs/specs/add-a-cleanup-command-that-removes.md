# Add a cleanup command that removes landed and discarded run workspaces and their session transcripts
Intent: The maintainer wants a deliberate way to reclaim the disk that finished runs leave behind. Today `rad-run land` and `rad-run discard` only record a decision: the run's folder (its workspace clone, raw session streams, evidence and meter files) stays under the runs root forever, and so does Claude Code's own saved transcript of each session. `rad-run draft` leaves the same behind: a draft folder (clone, stream, state) and a transcript folder for every draft, finished or not. The maintainer runs `rad-run clean`, and the folders and transcripts of runs that are landed or discarded, and of drafts that are finished, go, and nothing else does. "Good" = after a clean, a landed or discarded run leaves no folder under the runs root and no saved session transcript, and neither does a finished draft; a draft still running or waiting for its answer is kept; every run still open, stopped or in progress is exactly as it was; the repository, its branches, the remote and the event logs are untouched; and running it again is harmless.

Non-goals:
- Removing anything belonging to a run that is open (delivered, not landed, not discarded), stopped (blocked, timed out, retries exhausted) or still in progress.
- Deleting branches, refs, commits or event-log entries, in the repository, the run workspace or the remote. The event log stays the permanent record.
- Choosing runs by age, size or id, a dry-run mode, or a prompt before deleting. The command acts on every closed run.
- Cleaning a draft that is still running or waiting for an answer, or anything else under the runs root that is not a closed run's own folder or a finished draft's own folder.
- Changing `land`, `discard`, `queue` or how a run's folder is laid out.

Scope: v3/src/**, v3/bin/rad-run
Deletes: none
Frozen: v3/test/clean.test.js, v3/test/helpers/landfix.js, v3/test/helpers/queuefix.js, v3/test/helpers/gitrepo.js, v3/test/helpers/runrepo.js, v3/test/helpers/launchrepo.js, v3/test/helpers/spec.js
Budget: default
Assumptions:
- The command is `rad-run clean [--config <file>]`. It acts on all specs' logs at once, as `queue` does, so it takes no `--spec` and no `--run`.
- A "closed" run is one whose log holds a delivered `run-end` and later a `landed` or `discarded` event for the same run id, the same notion of closed that the review queue uses.
- "Run workspace and session transcripts" means the whole run folder under `runsRoot` (workspace clone, `stream*.jsonl`, `stderr*.txt`, `evidence.md`, meter and report files), which is what `runDir` names, plus Claude Code's own saved transcript of each session the run recorded. Evidence of a landed run survives in its commit message; a discarded run's evidence is deliberately removed with its folder.
- Claude Code's saved transcript for a session is the file `<sessionId>.jsonl` in the folder `$HOME/.claude/projects/<workspace path with every character other than letters and digits replaced by a dash>/`. The session ids are those recorded in the run's `session-end` events. The workspace path is the one `runDir` plus `work` gives, without resolving links. The `HOME` is the command's own environment. Other files in that folder, and the folder itself, are left alone.
- A run id that, joined to the runs root, would not stay inside that run's own repository folder under the runs root is not cleaned; it is reported under `skipped` with reason `unsafe-run-id`, and the command still succeeds (exit 0) for the other runs.
- Output is one JSON object on stdout: `cleaned` lists only runs from which something was actually removed, each as `{runId, spec, state, directory, transcripts}` (`state` is `landed` or `discarded`, `directory` is the run folder, `transcripts` is the count of Claude Code transcript files removed); `skipped` lists `{runId, reason}` for runs not cleaned for a reason other than being already gone. Succeeding with nothing to clean exits 0.
- The command reads only the `runsRoot` key of the runner config, as `land` does, so it does not need Claude installed. No new event type is recorded, so the event log is not changed.
- The command refuses to run inside a model session (`RAD_RUN_DIR` set in its environment), as `land` does, because deleting is a human step.
- A damaged log anywhere, or an unusable config, stops the command before anything is removed (fail closed, as `queue` does).
- A draft is a folder named `draft-` plus 8 hex digits under `drafts` in the repository's folder under the runs root (what `runDir(repo, 'drafts/<id>', runsRoot)` names). It is finished when its `state.json` parses to an object whose `pending` is `false`; `rad-run draft` writes `state.json` only after a session ends and sets `pending: true` while its one question awaits an answer. No `state.json` means still running; `pending: true` means `--answer` still needs it. Both are kept.
- A draft's session id is recorded only while it is pending, so its transcripts cannot be found by id. Each draft runs in its own `work` folder, so Claude Code's project folder for that path (same naming as for runs) belongs to that draft alone, and the whole project folder is removed with the draft. A draft's spec and tests were already copied into the repository; nothing else in its folder is needed.
- The report gains `drafts`: each removed draft as `{draftId, directory, transcripts}`, where `transcripts` is `true` if a project folder was removed. An unreadable draft goes under `skipped` as `{draftId, reason: "unreadable-draft"}`.
Credentials: none

## Rules   (what must be true, never how)
R1.  WHEN `rad-run clean` runs THE command SHALL remove the run folder of every run that is landed or discarded, and SHALL NOT remove anything belonging to a run that is open, stopped, or still in progress. IF a closed run's folder is already gone THEN it SHALL succeed without error and without listing that run, so that running the command again removes and lists nothing.
R2.  WHEN `RAD_RUN_DIR` is set in the command's environment THE command SHALL refuse with reason `inside-session`, exit 1, and remove and change nothing.
R3.  WHEN a closed run is cleaned THE command SHALL also remove the saved Claude Code transcript of each session the run's log recorded, and SHALL NOT remove any other session transcript, including those of other runs and unrecorded sessions in the same folder. IF a recorded transcript does not exist, or the run recorded no sessions, THEN it SHALL succeed without error.
R4.  THE command SHALL remove only the closed run's own folder and its own session transcripts: it SHALL NOT follow a link out of a run folder, SHALL NOT remove or alter the repository, any branch or ref, the remote, or any other file or folder under the runs root except a finished draft's own folder (R9), and SHALL NOT remove the runs root itself. IF a run id would resolve outside its own folder under the runs root THEN it SHALL skip that run, name it with reason `unsafe-run-id`, and still clean the others.
R5.  THE command SHALL append no event to any log and SHALL change no ref, file or remote in the repository; a run's closed state, and the review queue, are the same after it as before.
R6.  WHEN the command succeeds THE command SHALL print one JSON object with `cleaned` (each run it removed something for, with its run id, spec, how it closed, its folder, and the number of transcripts removed), `drafts` (each draft it removed) and `skipped`, and exit 0.
R7.  IF any event log is damaged or unreadable, or the config is unreadable, not an object, or has no usable `runsRoot` THEN the command SHALL exit 2 with an error message and SHALL remove nothing, for any run or draft.
R8.  THE command SHALL accept only the optional `--config <file>`; WHEN given `--spec`, `--run`, any other flag, a stray argument, or a flag without its value THEN it SHALL exit 2 with the usage text, which SHALL list `rad-run clean`, and remove nothing.
R9.  WHEN `rad-run clean` runs THE command SHALL remove every finished draft of the repository (its `state.json` has `pending: false`) together with Claude Code's project folder for that draft's `work` path, and list it under `drafts`; it SHALL NOT remove a draft with no `state.json` or with `pending: true`, nor a folder under `drafts` whose name is not a draft id, nor any other draft's project folder. IF a draft's `state.json` is unreadable or not an object THEN it SHALL keep that draft, list it under `skipped` with reason `unreadable-draft`, and still clean the rest.

## Edge cases   (input -> expected, each tied to a rule)
E1.  a landed run, a discarded run, an open run, a blocked run and a run with only a run-start -> the landed and discarded folders are gone; the other three are untouched; the queue still shows the open run   (R1)
E2.  {empty} a repository with no event logs and no runs -> exit 0, `cleaned` is empty   (R1, R6)
E3.  {missing} a closed run whose folder was already removed -> exit 0, not listed, no error   (R1)
E4.  clean is run a second time -> exit 0, `cleaned` empty, nothing else changed   (R1)
E5.  a run landed by the real `rad-run land` -> its folder is gone; local main and origin main are the same commit as before   (R1, R4)
E6.  `RAD_RUN_DIR` set -> reason `inside-session`, exit 1, the closed run's folder and the logs unchanged   (R2)
E7.  a closed run with a recorded session -> its stream files and its Claude Code transcript are gone; another run's transcript, and an unrecorded `.jsonl` in the same project folder, remain; `transcripts` is 1   (R3, R6)
E8.  {zero} a closed run with zero recorded sessions -> no Claude Code transcript is removed, `transcripts` is 0, another run's transcript remains   (R3)
E9.  {missing} a recorded session whose Claude Code transcript file does not exist -> exit 0, the run folder is removed, `transcripts` is 0   (R3)
E10. a link inside a closed run's folder pointing at a folder outside -> the link is removed, the target's contents remain   (R4)
E11. a closed run whose id is `../../<some other folder>` -> skipped with reason `unsafe-run-id`, the other folder's contents remain, a normal closed run in the same repository is still cleaned, exit 0   (R4, R6)
E12. open runs, files elsewhere under the runs root, and every ref -> unchanged; the runs root itself still exists   (R4)
E13. any successful clean -> the event logs and `for-each-ref` of the repository and origin are byte-for-byte as before   (R5)
E14. a landed run and a discarded run (the latter with a recorded session) -> `cleaned` has two entries with runId, spec, state `landed`/`discarded`, directory and transcripts (0 and 1); `skipped` is empty   (R6)
E15. a damaged log in one spec -> exit 2, an error naming the log line, nothing removed for any spec   (R7)
E16. {non-array} {missing} a config that is absent, not JSON, `{}`, a top-level array, has `runsRoot` as an array, or has a relative `runsRoot` -> exit 2 with an error each time, nothing removed; the same run is cleaned once the config is good   (R7)
E17. `--spec`, `--run`, `--nope`, a stray word, or `--config` with no value -> exit 2, usage text lists `rad-run clean`, nothing removed   (R8)
E18. a finished draft, a draft with `pending: true`, and a draft with no `state.json`, each with a project folder -> the finished draft's folder and project folder are gone and it is the one entry in `drafts` with `transcripts: true`; the other two drafts and their project folders are untouched   (R9, R6)
E19. a finished draft whose project folder does not exist -> its folder is removed, `transcripts: false`, exit 0   (R9)
E20. a draft whose `state.json` is not JSON, another that is a JSON array, and a folder `drafts/notes` -> all three kept; the first two skipped with `unreadable-draft`; a finished draft beside them is still removed; exit 0   (R9, R4)

## Checks   (frozen at the run snapshot)
C1  [R1,E1,E2,E3,E4,E5]: node --test --test-name-pattern='\[R1\]' v3/test/clean.test.js
C2  [R2,E6]: node --test --test-name-pattern='\[R2\]' v3/test/clean.test.js
C3  [R3,E7,E8,E9]: node --test --test-name-pattern='\[R3\]' v3/test/clean.test.js
C4  [R4,E10,E11,E12]: node --test --test-name-pattern='\[R4\]' v3/test/clean.test.js
C5  [R5,E13]: node --test --test-name-pattern='\[R5\]' v3/test/clean.test.js
C6  [R6,E14]: node --test --test-name-pattern='\[R6\]' v3/test/clean.test.js
C7  [R7,E15,E16]: node --test --test-name-pattern='\[R7\]' v3/test/clean.test.js
C8  [R8,E17]: node --test --test-name-pattern='\[R8\]' v3/test/clean.test.js
C9  [R9,E18,E19,E20]: node --test --test-name-pattern='\[R9\]' v3/test/clean.test.js

## Done
All checks pass and the rest of the v3 suite still passes. Scope clean and no frozen file modified. In a scratch repository, after one run is landed and another discarded through the real commands, `rad-run clean` removes both run folders and their saved session transcripts, leaves a third open run and its queue entry untouched, removes a finished draft from `rad-run draft` and keeps one waiting for its answer, prints what it removed, and a second `rad-run clean` removes nothing.
