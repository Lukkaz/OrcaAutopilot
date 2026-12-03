# Decisions

| Decision | Reason |
| --- | --- |
| Keep claims in GitHub and local execution state in Orca | Two clients can arbitrate a claim through an expected branch commit. Host-specific terminal and worktree IDs stay local. |
| Bind designation to an issue digest and policy to a default-branch commit | Operators can identify the authorized content and configuration even if a PR changes them. |
| Give the reviewer a separate worktree and assignment | Review evidence must refer to the proposed head. Worktrees still share host privileges. |
| Preserve ambiguous pending operations | Retrying a write after a disconnect can duplicate a session or conflict with a remote result. |
| Use GitHub's guarded merge queue for autonomous integration | The queue enforces repository rules at integration time. An operator can separately merge through GitHub under repository policy. |
| Archive committed TypeScript at the ZIP root | Orca transpiles the manifest entry points. A resolved Git commit identifies the files distributed. |
