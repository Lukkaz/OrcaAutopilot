# Supervised native pilot on the disposable repository

On December 3, 2026, Orca 1.4.287 on Windows loaded a frozen candidate copied from the working tree over `892ba6b77724eab46d6167e6112c795b6e760ca4`. The copy used manifest version `0.1.2` and the unique key `local.autopilot-pilot-1cc5de76` for isolated storage. The existing installed plugin stayed in place. The only selected project was `6cae4077-324e-4cdf-addf-1acf3845f9dd`, GitHub repository node `R_kgDOWF-0Zw`.

| Frozen input | Fingerprint |
| --- | --- |
| Orca plugin inspect content hash | `8cda8e727f7a6418f39612562257fd8f8d1e20b89baa66c7c99f38a61f071667` |
| Orca development approval | `ap1-585e9c163f181ab013d39579c7d812e1` |
| execution.ts SHA-256 confirmed by launch worker | `d27ef9a41b22af15c760dbd2b7a305a15f3763521dcb73c1619bf1e1387d30fb` |
| engine.ts SHA-256 | `f07835046c25873e840655edc2f7d2bb1b6c98b2ea0e0ee93e393c5e43ab71e5` |
| github.ts SHA-256 | `ce3f07acf36689bb594ee4e8f5096fd684d3ccea83119749ca1941492075cc08` |
| pipeline.ts SHA-256 | `9a69e5c7b6deb4d47009585a4373bc29c2a82766de8673f782cf88e136d0eea7` |
| worker.ts SHA-256 | `5d4c2e2ba0df0e7d7eb5165fb66c528365f7a6638ce2c0503e20c2b71bc2c20d` |

The operator used `orca plugin dev request` with the native `autopilot` panel identity to select the fixture, finish onboarding, create the issue, preview its full text and confirm its ready designation. The maintainer was Lukkaz and the reviewed issue digest was `7889a4d4b7b83c3246f589d2f6f9996c5138b53dfacc7c81501b34bfb2ab62a0`. Direct REST inspection returned issue 16 as the sole open ready issue before the operator selected Start in assisted mode. The base was `194e305a145b51fef9d0efe765494ac06e4e6b6c`. The task permits changes only to `greeting.test.cjs` and requires the existing fixture contract jobs. [Issue 16](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/16)

## Author, controlled restart and review

The first adapter opened Codex with the assignment pointer visibly present as an unsubmitted draft in terminal `term_cea977b4-1111-4e23-801c-b1e62a701e92`. The operator sent Enter once in that terminal and observed the existing turn start. Author assignment `94cf6229-7274-4fb1-9771-4fc864d49af8` completed at `412a85caf6d5f2c8c47a063a92d259f188dc13cb`. Its receipt reported three passing tests. The commit adds one test to the permitted file.

When the launch worker announced its updated adapter, the operator paused the scheduler before review. After the worker confirmed the new SHA-256, the operator unloaded the first frozen copy, loaded a second frozen copy with the same isolated key, verified the persisted Paused task, then resumed. This occurred before the coordinator's later instruction to retain the original copy. The pilot therefore exercised a supervised restart across two adapter revisions.

| Second frozen input | Fingerprint |
| --- | --- |
| Orca plugin content hash | `2e34aa513d448faea9d09a16db15a050e496fc04c6075b9e422312884987e8e5` |
| Orca development approval | `ap1-86ecd08d2a3414140f4df3ffe5eca07f` |
| execution.ts SHA-256 | `24d24c1e1151c76911f3e80f9c68c368f1cacf9ae428a4e3f7e79fe6d690c86e` |
| engine.ts SHA-256 | `968158ac1603455effef71ccb7a16946bf31bbf12c63d963ac754f388ead4884` |
| pipeline.ts SHA-256 | `f899868ae5a07ef76c9346d24034cdb6347bfbcca949daf2b1710becf29a5fe1` |
| local-orca.ts SHA-256 | `68107dbfdcab1afe06ffb2223f9e2e42d73884132c635cd5cf64b63b664bb829` |

The plugin opened draft PR 19 against main for the authored commit, then launched a separate reviewer in its own worktree. The changed-file list contained only `greeting.test.cjs`. All three Actions jobs passed. [PR 19](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/19) · [First contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47212416004/job/144633020926) · [Second contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47212401661/job/144632965053) · [Receipt job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47212416157/job/144633021533)

## Merge and release

Reviewer assignment `98c70643-f94b-44f7-8fd9-bc057d1b42bc` completed without operator input. Its exact-head receipt approved the authored commit with no findings and reported three passing Node tests plus seven assertion cases. Native polling advanced from CI_PENDING to READY_TO_MERGE. The operator independently read the PR state, branch, base, file list, head and successful check conclusions, then ran `gh pr merge 19 -R Lukkaz/orcaautopilot-live-20261203 --merge --match-head-commit 412a85caf6d5f2c8c47a063a92d259f188dc13cb`. GitHub recorded Lukkaz's merge at 22:00:09 UTC and closed issue 16 as completed at 22:00:11 UTC. [Merge commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/9b660defd1e591fe4decf4459ff7ab4dcd727172)

Two native ticks returned CLEANUP_PENDING, then COMPLETE. Git and Orca worktree inventories both showed zero issue-16 worktrees. The generation 1 ledger record for execution `eb284ba7-ce50-440a-947b-828c01b42a39-16` and installation `12b87214-fc09-4047-8b9c-5011d570a243` showed PR 19 and state `released`. The scoped emergency stop returned Stopped, the temporary development folder unloaded, and the pilot key was absent from the host plugin list. Other workers' fixture worktrees were preserved. [Claim release](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/fcd60cbc531f9357da9c6a5eaac26c4a26dbc925)
