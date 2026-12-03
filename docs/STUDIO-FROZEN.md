# Frozen native launch pilot

On December 3, 2026, this pilot ran on Windows with Orca 1.4.287 against the disposable repository `Lukkaz/orcaautopilot-live-20261203`. The working source was copied from the shared checkout at `892ba6b77724eab46d6167e6112c795b6e760ca4`, including uncommitted candidate changes. The copy retained manifest version 0.1.2 and used the unique development key `local.autopilot-frozen-48e370ad` for isolated storage.

| Frozen input | Fingerprint |
| --- | --- |
| Orca plugin content hash before start | `963e43bf2245742f3f11c8a4a7c128311eae49d78f9e0c921a96283ef7ae3b57` |
| Development approval | `ap1-6d4cc353a66eb54e42cbe87e294d0a94` |
| execution.ts SHA-256 | `50ab20d8da91527dded165348690e20e847bc9842751b0764a8cd06c5a065eb5` |
| engine.ts SHA-256 | `5c15d3bc5ece3eb7209695bff428fcae91a5f1d19f0565ec110ec42dfcf89306` |
| github.ts SHA-256 | `e67d8c1df734a3eef2a09846d79e6605e1a379625e5b51f804662e3d191244d6` |

The native panel created issue 21 and previewed its change to `greeting.test.cjs`: resolve fixture paths relative to the test file and preserve each assertion. The operator confirmed digest `0b3b74e2b54a20fd0a119a8244ee91802614e1f43db5fc5d511d3813622537a9`. The conflict-fixture owner confirmed issue 17 was closed. A GitHub REST read showed issue 21 was the only open ready issue before the operator started assisted mode. The fixture base was `9b660defd1e591fe4decf4459ff7ab4dcd727172`. [Issue 21](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/21)

The scheduler acquired generation 1 for execution `db4e2cb2-82ae-47b6-bfeb-2298db909b00-21` and installation `d588c5ab-a6a6-4d77-a254-84c67cd6773a`. A read-only terminal inspection showed Codex working on the author assignment in `term_01ec9281-0ea6-428d-abeb-182796d56ede` seven seconds into its turn. The frozen adapter used `orca agent launch` with a terminal surface and an assignment pointer.

## Review and operator merge

The author receipt for assignment `c2fb45e7-9f95-4926-8c13-c982fbca4726` identified commit `8ddf18f1e23aea15e50d07ecd33e9cd0a7f1a895`. The adapter published the commit, opened draft PR 22, and launched a separate Codex reviewer. Read-only inspection showed the reviewer working in `term_07226951-8769-435f-8396-91d0a769a1b2`. Neither role required manual Enter, prompt redelivery, retry, restart, or operator edits.

Reviewer assignment `e0a39da0-36d1-4545-9cd4-733529ad02ab` approved the same commit with zero findings. Both receipts recorded three passing tests with zero skips from the repository root and from the system temporary directory using absolute test paths. The reviewer also confirmed that only the allowed file changed. The panel reported READY_TO_MERGE after the two contract jobs and the receipt job succeeded. [PR 22](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/22) · [First contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47213564893/job/144637010027) · [Second contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47213549434/job/144636954442) · [Receipt job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47213564731/job/144637008769)

The operator used the native panel handlers for onboarding, issue creation and designation, Start, and polling. After independently checking the review receipt, PR identity, changed-file list, ready state and all three job conclusions, the operator ran `gh pr merge 22 -R Lukkaz/orcaautopilot-live-20261203 --merge --match-head-commit 8ddf18f1e23aea15e50d07ecd33e9cd0a7f1a895`. GitHub merged at 22:06:12 UTC and closed issue 21 as completed at 22:06:14 UTC. [Merge commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/119612f6a4e23f5b09e78795ea3097105a3a44ce)

## Cleanup and freeze verification

The native task reached COMPLETE, and the operator's scoped emergency stop returned Stopped. The GitHub ledger recorded generation 1 as released with PR 22. Orca's fixture inventory, Git's worktree registry and the filesystem each showed zero issue-21 worktrees. After cleanup, `orca plugin inspect` returned the same content hash recorded before launch. The development unload succeeded and the pilot key disappeared from the host plugin list. [Claim release](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/feaf4d0b28ca7195bdda4aac6ad10602f85a00bc)
