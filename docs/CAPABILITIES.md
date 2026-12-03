# Capabilities

Run `orca plugin inspect .` to inspect the execution level, declarations, contributions and content hash. Run `orca plugin validate .` to check the manifest against this host.

The starter manifest declared `storage:own` and a components sidebar. Orca described the trusted worker as a separate Node process running with the host user's account access. Storage scope describes the Orca API surface. It does not sandbox Node.

For each integration identify its entry point, permission, data read or written and test evidence. An installed host CLI alone cannot establish that the worker calls it. See [implementation status](IMPLEMENTATION-STATUS.md).

## Current manifest inspection

Orca 1.4.287 recognized the Autopilot sidebar and scheduler status item. The working manifest requests the following grants.

| Declaration | Access described by Orca |
| --- | --- |
| `storage:own` | Store plugin-owned data. |
| `workspace:read` | Read projects, workspaces, paths, branches, agent status and terminal metadata. |
| `workspace:create` | Create local or SSH worktrees. Project setup scripts can run during creation. |
| `agent:read` | Receive agent status changes. |
| `agent:launch` | Start and resume local or SSH workspace agents. |
| `terminal:send` | Open terminals, send commands and close eligible terminals. |

## Which identity performs the work

Orca's worker API creates local worktrees and launches agents. The plugin requests skipped project setup during worktree creation. Agent listing and terminal closure support assignment tracking and operator stop. Cleaned worktrees are removed using the local Orca CLI. Orca documents the version and permission requirements for each method. [Pinned host API reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-host-api.md)

Git fetch and push use host Git credentials. Issue and policy reads, claim ledger mutations, PR creation, CI inspection and guarded merge queue requests use the authenticated GitHub CLI. None of the six Orca permissions independently establishes repository write access. The manifest describes host API authority and the trusted execution profile. [Pinned manifest reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-manifest.md)

The sidebar displays worker snapshots and sends commands. Read-only discovery, mock host tests and manifest validation each give different evidence from a live remote mutation. For feature-by-feature evidence see [implementation status](IMPLEMENTATION-STATUS.md). For credential and worktree isolation boundaries see [security](SECURITY.md).
