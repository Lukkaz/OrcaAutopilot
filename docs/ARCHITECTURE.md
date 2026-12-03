# Architecture

The right-sidebar panel sends typed dashboard requests to the worker. The worker discovers repository readiness, accepts operator actions and persists run state in Orca storage. The scheduler advances one durable operation per eligible task. A pending operation after reload requires reconciliation before retry. [Dashboard protocol](panel-api.md) · [Pipeline interface](pipeline-api.md)

| Component | Responsibility |
| --- | --- |
| Policy and configuration | Read the selected default-branch commit, verify the issue designation and resolve dependencies. |
| GitHub adapter | Store renewable issue claims on the coordination branch using expected-head writes. Correlate the execution branch, PR and head. |
| Execution adapter | Create local worktrees, launch author and reviewer sessions and validate completion receipts against assignment ID, role and commit. |
| Pipeline and engine | Dispatch eligible work, inspect review and CI, enforce repair limits and record intervention or completion. |
| Merge and cleanup | Check guarded queue policy and exact-head evidence before queue submission. Verify merged identity and local workspace state before removal. |

A lease check and an Orca action occur on different systems. Recovery reconciles selected interrupted worktree and publication steps against observed host and GitHub state. An ambiguous effect can still require operator inspection. [GitHub adapter](github-api.md) · [Security boundaries](SECURITY.md)

## Workflow and recovery

The controller stores each task's phase, execution identifiers, pending side effect, reviewed commit and time-stamped workflow history. Older tasks acquire history on their next transition. External observations drive state changes. Closing a panel does not suspend the worker.

| States | Entry evidence and next operation | Failure behavior |
| --- | --- | --- |
| DISCOVERED, QUEUED | Open issue with an authorized content digest; admitted dependencies and scheduling policy | Skip invalid or cyclic intake and reevaluate on the next scan |
| CLAIMED, PROVISIONING | GitHub accepted the claim generation; record the workspace intent before creating or launching | Match the exact execution branch and clean base before adopting an interrupted workspace |
| IMPLEMENTING, IMPLEMENTATION_VALIDATION | Orca returned a terminal ID; verify the assignment receipt, local head, history and scope before publication | Preserve dirty or ambiguous work, observe a missing startup event within its grace period |
| PR_CREATED, REVIEWING | Matching repository, source branch, PR number and head; independent worktree based on that head | Recover a matching PR on restart; a changed head invalidates earlier review |
| CI_PENDING, REMEDIATION_REQUIRED, REMEDIATING | Require named successful checks and a current review; a failed check or actionable review finding can launch scoped repair | Cap attempts, reject a patch without progress, retain diagnostics |
| READY_TO_MERGE, MERGING | Fresh gates, matching ownership and exact head; supervised approval or explicitly enabled guarded queue | Preserve queue intent on ambiguous delivery and wait for GitHub to confirm merger |
| MERGED, CLEANUP_PENDING, COMPLETE | GitHub confirms the reviewed head merged; verify and remove each owned worktree, then release the generation | Journal each removal; preserve unfamiliar panes, ignored files and dirty work |
| BLOCKED, FAILED, CANCELLED, RECOVERY_REQUIRED | Denied operation, exhausted retry budget, cancelled queue entry or uncertain external side effect | Expose eligible retry actions and retain work requiring operator inspection |
