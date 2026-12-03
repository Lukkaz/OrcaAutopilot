# Live CI remediation on the disposable GitHub fixture

The December 3, 2026 run used the local Windows Orca trusted worker, the installed Codex CLI, Git, GitHub CLI and GitHub Actions. The plugin checkout was at `22ab5af1e5da6d37942be71443289966240330a9` at intake. The shared development workspace permits concurrent edits and worker reloads. The only remote target was `Lukkaz/orcaautopilot-live-20261203`.

## Fixture design

The request commit establishes a SHA that a second commit can record. A read-only Actions workflow runs on pull requests that change `remediation-request.txt`. It derives the first commit from the PR base and head, then compares `remediation-receipt.txt` byte for byte with the 40-character SHA and a single LF. A mismatch produces a file annotation containing the expected value. Separate existing contract tests continue to run. This deliberate two-stage fixture exercises real CI feedback and changes the reviewed content on remediation. [Fixture setup PR #7](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/7)

The setup PR added only the workflow. Both existing contract jobs and the receipt job passed on its change. The operator merged it with `gh pr merge 7 --merge --match-head-commit 588104ac4d501fb1ee9248685d4e7dcab8cda1b4`, producing base `3d0382a048bd1b4d68086d86dc1b9d10c9a3b017`. [Setup merge](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/3d0382a048bd1b4d68086d86dc1b9d10c9a3b017)

## Intake and execution

`scripts/task.mjs create`, `inspect` and `ready` created issue 8 and designated its reviewed revision `c59a39061bdd4154bffdff437a204e2e822bee971edfd42e8bf094ebe203b1f1`. The real `dashboard.action` start request moved the onboarded fixture from Stopped to Running in assisted mode. A subsequent `dashboard.tick` reported IMPLEMENTING in its assigned worktree. [Fixture issue #8](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/8)

Orca 1.4.287, Git 2.56.0.windows.4 and GitHub CLI 2.103.3 ran the integration. The author produced `08a4b2355daa498ca4d8b97b813aac780a188cc0` and the plugin created draft PR 9. After a dev-worker disconnect during publication, the next tick recovered the existing PR and dispatched review to a separate worktree at that SHA. [Implementation PR #9](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/9)

`gh pr checks 9` showed both contract jobs passing and the receipt job failing. Reading `check-runs/144608693992/annotations` returned a failure on line 1 of `remediation-receipt.txt` instructing the author to add the full original commit SHA and exactly one LF, retaining the original commit. [Failed receipt check](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47205583980/job/144608693992)

The initial review launch left an idle Codex terminal without a completion receipt. The operator redelivered its original assignment to the same terminal using Orca orchestration and selected Retry. Reviewer assignment `bf483ac7-2041-4beb-84d9-a4d48ffa9636` then approved the first-stage implementation at the original SHA, verified the bytes and recorded two passing local tests. The scheduler entered REMEDIATION_REQUIRED after inspecting the failed GitHub check and launched a remediation author.

Remediation assignment `9b279428-64b9-4952-8e72-a37a6f2cdfd2` read the annotation, added the requested receipt and committed `4c85c545c967602bfcc220e1abbfebc03c3b4ef8` on top of the original request. The same PR received both commits. Both contract jobs and the receipt check passed on the new head. [Remediation commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/4c85c545c967602bfcc220e1abbfebc03c3b4ef8) · [Passing receipt check](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47206471228/job/144611904803)

## Final review, merge and cleanup

A second dev-worker reload occurred after creation of the final review workspace and before agent launch. The task entered RECOVERY_REQUIRED. The operator verified one matching nonprimary workspace at the changed head, clean tracked and ignored-file checks, no review receipt, no agent, and a single native shell still showing its initial prompt. Its last output was 595 ms after creation. The operator recorded the exact nonce, commit, pane handle, incarnation and output timestamp in the Orca workspace comment. Explicit Retry adopted that workspace. The recovery change persists review identity before workspace creation and checkpoints the returned workspace before marking a launch in progress. An ambiguous launch remains blocked.

The final reviewer's prompt initially remained pasted in its terminal. The operator delivered the assignment to that same terminal through Orca orchestration. Reviewer `61cea512-d93b-4a7f-a83f-02bc1aa73454` approved the changed SHA after checking both Git blobs, the PR base, commit ancestry, passing GitHub jobs and two passing Node tests. The original request was 26 bytes and the receipt was 41 bytes. Independent approval was recorded in Orca. The dashboard subsequently showed READY_TO_MERGE for `4c85c545c967602bfcc220e1abbfebc03c3b4ef8`, with one remediation.

The operator verified that the PR was open, ready for review, targeted `main`, had the claimed source branch and three successful checks. `gh pr merge 9 --merge --match-head-commit 4c85c545c967602bfcc220e1abbfebc03c3b4ef8` completed at 21:32:14 UTC. GitHub closed issue 8 as completed. [Merge commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/194e305a145b51fef9d0efe765494ac06e4e6b6c)

`dashboard.tick` returned COMPLETE. The local Orca inventory contained zero issue-8 worktrees, and `git worktree list --porcelain` showed only the fixture primary checkout. GitHub's issue-8 ledger record had generation 1, PR 9 and state `released`. The operator then used `dashboard.action` with `emergencyStop` and observed Stopped. [Lease-release commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/4465debdefe8fb1532a7e3f11169c5fca0c98e82)
