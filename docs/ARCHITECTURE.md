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
