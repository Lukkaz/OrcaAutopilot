# Live assignment effort on Windows

A real Codex author reported 8 completed units and 2 remaining, then 10 completed units and 0 remaining. Autopilot's production `readEffort` returned **20%** and **0%** remaining while Orca still reported the agent as working. A later, separately validated completion receipt confirmed the task finished.

## Candidate and fixture

On December 3, 2026, the pilot ran on Windows with Orca 1.4.287, Node 26.12.1 and Git 2.56.0.windows.4. The frozen 0.1.6 working snapshot was based on commit `f75096f62fd346c719432f433d9f3d6b37a53f9c` and included uncommitted effort changes.

| Frozen input | SHA-256 |
| --- | --- |
| `src/execution.ts` | `830ff61fde6d505f3d5910267355bad524517eabb3f93eb8635aec2774eea65e` |
| `src/effort.ts` | `f15be90d176197657481cc26d30cbfaade9704c99ed78729d56831df66e8ada8` |
| Temporary plugin, `orca plugin inspect` before development load | `dc73016ae7b82901334edd7507f46219cbbbe6e2cb627692c571018aa1c126d5` |

The temporary native plugin `local.effort-pilot-3eddf173` used the candidate's seven capabilities and a small verification worker as its entry point. It created one local worktree from existing fixture commit `119612f6a4e23f5b09e78795ea3097105a3a44ce` of `Lukkaz/orcaautopilot-live-20261203`. The synthetic assignment asked Codex to verify fixture portability and greeting bytes, then make an empty local verification commit. The task supplied no unit weights or percentages. This exercise required no GitHub writes.

The harness invoked `createExecution(orca).launch(config, task, 'implement')`, which launched a Codex terminal with the production assignment pointer. Assignment `51ca0e32-c89a-450c-9eac-12933be5bd34` ran on terminal `term_c20f3ce4-a2aa-4b5c-82a2-827a1a3d5eb1`, in workspace `identity:wt2:local:100c00e2-769b-421a-8e3a-9b6630b8664b`. The launch needed one delivery.

## Observations

`orca plugin dev request <folder> probe.sample --environment local --panel autopilot --json` called the frozen `readEffort(config, task)`, queried `agents.list` for the assigned terminal and recorded Git status, head and tree. The harness only read the effort file. A separate filesystem read confirmed each value in the agent's assignment-specific `.effort.json` under the worktree's private Git directory.

| First sample in state (UTC) | Orca agent state | Completed units | Remaining units | Percent remaining |
| --- | --- | ---: | ---: | ---: |
| 23:21:24.518 | working | — | — | Unknown |
| 23:21:47.380 | working | 8 | 2 | 20% |
| 23:22:01.854 | working | 10 | 0 | 0% |
| 23:22:06.523 | done | 10 | 0 | 0% |

The observed denominator stayed at ten units. Production `poll(task, 'author')` accepted the matching completion receipt at head `02fb5be5e6a24630b21cac9bc611caec10a86734`. Codex reported three tests passed, zero failed and zero skipped in each of two runs, one from the checkout root and one using absolute test paths from the system temporary directory.

All 39 samples returned clean `git status --porcelain --untracked-files=all`. Final inspection confirmed a single empty child commit and the same tree `e4854b1ae49329961c2ac0afb141044d4e634ddd` before and after reporting. `git diff --name-only <base> HEAD` was empty.

## Cleanup and coverage

After completion, the temporary harness's `stopTerminal` call refused to close the terminal. Orca's inventory marked its pane orphaned. The operator independently matched the launch's terminal handle, recorded pane key, workspace path, Codex identity, incarnation and last-output timestamp, then closed that exact handle through `orca terminal close`. A fresh inventory showed only the original setup shell with its original incarnation and output timestamp.

After a final branch, head, clean-status and ignored-file check, `orca worktree rm --environment local --worktree <owned identity> --delete-branch` removed the worktree and reported its local branch preserved. The operator confirmed the branch still pointed to the empty verification commit, verified it was absent from Git's worktree registry, then deleted that exact ref with an expected-head condition. Both Git and Orca subsequently listed only the fixture primary checkout, which remained clean on `fixture/required-check`. The pilot path and branch were absent. The frozen harness files retained their original hashes, and `orca plugin dev unload` removed its temporary key.

Coverage is one local Codex implementation assignment on Windows, using the isolated harness. The two values establish delivery and arithmetic for self-reported effort. Calibration against elapsed time, review and remediation assignments, other agents and hosts, shared reports and dashboard rendering remain unverified by this pilot.

## Separate peer and native sidebar check

The 8 completed and 2 remaining units were replayed against disposable issue 36, retaining the original observation time. A separate peer reader fetched the recorded claim and stage from GitHub, and the installed Windows sidebar displayed **20% remaining** beside the active issue. Its relative age matched the older sample. The narrow native screenshot captured the team, queue counts, issue, bar and source. Both processes used one machine and one GitHub login. The test released its own claim and closed the issue. [Disposable display test](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/36) · [Recorded peer observation](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/8d1e5af4c86a7dd0fc8433c6bcc3565fb07ea719)

The first transport test revealed that the peer reader dropped valid claims when given mixed-case GitHub repository names. The fix compares canonical repository names. Read-only inspection of the same immutable issue-35 commit returned the same 20% estimate for both spellings. [Earlier recorded observation](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/00471355bdb7f84db3543c5a758b67c655bb7fcb)
