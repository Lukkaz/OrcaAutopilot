# Implementation status

On December 3, 2026 the private live fixture exercised a two-client claim race and an assisted issue-to-PR run. The claim ledger used an expected branch commit so only one competing write succeeded.

| Stage | Observed result |
| --- | --- |
| Implementation | An Orca coding session implemented issue 2 in a dedicated worktree. PR 3 changed only `greeting.txt`. |
| Review | A separate Orca reviewer ran. The multiline review prompt needed the operator to submit it. The run also needed reload recovery. |
| CI | Two GitHub Actions jobs named `contract` passed on head `201d6261847fd9955ed9f3bdc6c226c5b2addade`. |
| Merge | The operator merged PR 3 at 21:03:01 UTC. Guarded queue submission has local test coverage and still needs a live acceptance run. |
| Cleanup | The operator closed two pristine setup shells created before pane tracking was introduced. Autopilot removed both worktrees, persisted COMPLETE and released generation 3 at coordination commit d367c3687479226b357805abfb854c5e5d77c59a. |

The fixture is private. [Issue 2](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/2) · [PR 3](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/3) · [First contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201808093/job/144595219701) · [Second contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201824726/job/144595280672)

The source also includes digest-bound issue authorization, default-branch policy reads, dependency scheduling, bounded remediation, head-bound reviewer receipts, guarded queue checks, local diagnostics and committed-source packaging. Use the [testing guide](TESTING.md) to verify the revision being installed. Live evidence above applies to that fixture run.

## Second supervised run

The native task form created issue 5 without a ready label. A maintainer designated the reviewed issue digest. The implementation and review ran in separate Orca worktrees. A read during agent startup initially missed the new agent. The operator retried observation of the existing session. A subsequent startup-grace change covers this race. The reviewer received its single-line assignment and generated its receipt without manual terminal input.

Autopilot opened PR 6 as a draft at `1bb34f67c3e837302a9a5716b763a2499afb613e`. Two Actions checks passed. The configured check and independent review let Autopilot mark the PR ready. The operator used GitHub's expected-head condition to merge at 21:15:58 UTC. Autopilot removed both worktrees and released generation 1. GitHub closed issue 5. The primary fixture checkout remained. Development reloads interrupted some panel requests during the run. The plugin reconciled the observed external state. [Issue 5](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/5) / [PR 6](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/6) / [Actions](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47204443079)

## Live remediation and fresh review

Issue 8 exercised a failing Actions job on a real PR. The remediation agent added a second scoped commit to PR 9. All three Actions jobs passed on the repaired head, `4c85c545c967602bfcc220e1abbfebc03c3b4ef8`. A development reload interrupted fresh reviewer provisioning. The plugin recovered the exact clean review worktree. The operator merged the reviewed head on GitHub at 21:32:14 UTC. GitHub closed issue 8, the generation 1 claim was released at `4465debdefe8fb1532a7e3f11169c5fca0c98e82`, and only the primary checkout remained in Git. The live runs used evolving development revisions on one Windows host. [Run evidence and operator interventions](LIVE-REMEDIATION.md)

## Acceptance remaining

The disposable repository's GitHub plan returned HTTP 403 for branch rules. Guarded queue submission with an independent GitHub approver has deterministic adapter and policy coverage. Live validation still requires an eligible repository. Other remaining qualifications include physically separate hosts, macOS and Linux, Claude Code, reviewer-requested repair, and prolonged provider outages. One installation runs one repository coordinator at a time and retains independent profiles for its other projects. [Acceptance matrix](TESTING.md)

## Distribution

The Windows Orca 1.4.287 host installed a pinned commit directly from the private Git repository using its own Git credentials. The installed key was `lukkaz.autopilot`. [Release verification](RELEASE-VERIFICATION.md)
