# Supervised README smoke test

On December 3, 2026, a Windows host running Orca 1.4.287, Node 26.12.1 and GitHub CLI 2.103.3 loaded Autopilot 0.1.5 from local revision `18e1ccb3a816ee04bef3ec78e9b706eb5d1d21a6`. The temporary plugin contained the committed `src`, `assets` and manifest from `git archive`. Its manifest ID changed to isolate its storage and approval.

| Input | Observed value |
| --- | --- |
| Development plugin | `local.autopilot-review-pilot-d4f0380a` |
| Orca inspect content hash | `9f185fc6292460de9bcba0b029aa26ca5dd7ad383e7b660388a8955ec24c752f` |
| Disposable repository | `Lukkaz/orcaautopilot-live-20261203` |
| Orca project and GitHub node | `6cae4077-324e-4cdf-addf-1acf3845f9dd`, `R_kgDOWF-0Zw` |
| Fixture default branch and starting head | `main`, `119612f6a4e23f5b09e78795ea3097105a3a44ce` |

The native panel handlers, called with `orca plugin dev request <folder> <handler> --environment local --panel autopilot`, selected the fixture, finished onboarding, created the issue, previewed its full text and confirmed its ready designation. Its scope was a README-only change documenting how to run `node --test` from the repository root. The preview named maintainer Lukkaz and returned digest `36aa1dfe5d7368fc6e341feb6b6488f41ac6af265087b96622bff0b0d67e20b7`. A GitHub REST read then showed issue 30 as the sole open issue carrying `ai:ready`. [Issue 30](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/30)

## Author, review and peer observation

After the separate claim race finished, the first Start request returned `Control unavailable for the current repository.` The next `dashboard.get` reported Idle, a fresh discovery timestamp and an available Start control. One further Start request succeeded in assisted mode. Native polling admitted issue 30, acquired generation 1 for execution `aa31c9fa-c4c3-4932-be63-8838dc157166-30`, and launched the author and reviewer through separate Codex terminals. Both completed from their initial assignment pointers.

| Role | Assignment | Observed result |
| --- | --- | --- |
| Author | `d494db3a-78e2-45fc-828a-e9b048dd283b` | Terminal `term_e8cc18f1-5b04-4d90-baa1-5031aaa791d4`. The receipt reported three tests passed with zero skips and a clean `git diff --check`. |
| Reviewer | `8dc2d40b-b84c-4023-8e95-a6adc578426f` | Terminal `term_d00309c0-43a5-49bf-bccf-196cf449bca4` in its own review checkout. Its receipt approved the authored head with zero findings and reported three tests passed with zero skips. |

The author receipt, reviewer receipt, both local HEADs and PR 31 identified commit `328ff0fc2dbd3c6d8cba05efd5f95fadc7e2e7f1`. The diff added four lines to README.md, preserving the original heading and description. GitHub's check-runs endpoint for this exact SHA returned three completed, successful jobs from the GitHub Actions app. [PR diff](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/31/files) · [Push contract](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47224189180/job/144674005812) · [PR contract](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47224203654/job/144674056768) · [PR receipt](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47224203629/job/144674056351)

A separate process on the same host ran the frozen `readTeamProgress` adapter with read-only GitHub queries and the existing account. It first observed PROVISIONING. While the reviewer worked, one partial read showed the generic PR-open state. At 23:07:00 UTC the adapter returned `partial=false`, REVIEWING, role reviewer, provider codex, PR 31 and the full reviewed SHA. Its row exposed zero actions. The shared report matched the generation, execution and 23:06:51 UTC claim heartbeat. [Persisted review stage](https://github.com/Lukkaz/orcaautopilot-live-20261203/blob/b3b1eef21b616bc9c333f540a4300b80ae39a760/progress/30.json)

## Manual merge and cleanup recovery

The panel reached READY_TO_MERGE with the exact-head review recorded. Immediately before the manual merge, a fresh GitHub read confirmed the open, ready, mergeable PR, fixture base, issue-30 branch, closing issue reference, file list and three successful checks. The operator ran `gh pr merge 31 -R Lukkaz/orcaautopilot-live-20261203 --merge --match-head-commit 328ff0fc2dbd3c6d8cba05efd5f95fadc7e2e7f1`. GitHub recorded the merge at 23:07:43 UTC and closed issue 30 as completed two seconds later. [Merge commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/ec6509e0a5264fe2157b3388aba2b925e3794f1f)

Cleanup required one operator intervention. The native task returned RECOVERY_REQUIRED and named author setup pane `term_a40ce7fd-a223-4d65-9dd6-03537f310115`. Orca's terminal list, show and read commands identified the original issue-30 checkout, title `Terminal 1`, no agent identity and only an idle PowerShell prompt. The operator rechecked the pane's incarnation `099a2679-9f04-4e07-a79d-de940212cb98`, unchanged output timestamp and prompt, then closed that single handle. One native task Retry completed cleanup and reported COMPLETE. The cleanup refusal did not identify which individual pane check failed.

Git and Orca each listed only the fixture's original primary checkout. Both pilot checkout paths were absent. The primary checkout remained clean on `fixture/required-check` at `6eee9f9`. GitHub showed issue 30's claim released with PR 31, generation 1 and installation `28523dd3-50c1-4a94-9ea5-c25c9a043714`. The scoped emergency stop returned Stopped. After `orca plugin dev unload`, the plugin list omitted the temporary key and showed the installed `lukkaz.autopilot` 0.1.4 running. [Claim release](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/e349203b035f8b0cc156053ae498eb12102b8911)

Final `orca plugin inspect` counted 67 files and reported `29d768f405e7ae946dbd548b5469b131068675062485825380e0b4af5a4bc3c5`. Byte comparison with the candidate archive and isolated manifest verified all 59 initial files. The eight added files were generated by Orca during development load under `.orca`.
