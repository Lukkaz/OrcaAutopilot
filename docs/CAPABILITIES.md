# Capabilities

Run `orca plugin inspect .` to inspect the execution level, declarations, contributions and content hash. Run `orca plugin validate .` to check the manifest against this host.

The host transpiles TypeScript and native panel components on load. A contributed status item keeps the trusted worker running while enabled. The adapters target local Git worktrees.

## Current manifest inspection

Orca 1.4.287 recognized the Autopilot sidebar and scheduler status item. The working manifest requests the following grants.

| Declaration | Access described by Orca |
| --- | --- |
| `storage:own` | Store plugin-owned data. |
| `workspace:read` | Read projects, workspaces, paths, branches, agent status and terminal metadata. |
| `workspace:write` | Open the selected task workspace in Orca. |
| `workspace:create` | Create local or SSH worktrees. Project setup scripts can run during creation. |
| `agent:read` | Receive agent status changes. |
| `agent:launch` | Start and resume local or SSH workspace agents. |
| `terminal:send` | Open terminals, send commands and close eligible terminals. |

## Which identity performs the work

Orca's worker API creates local worktrees with project setup skipped. The worker discovers enabled agents with `orca agent installed` and launches through `orca agent launch --environment local --surface terminal`. It records the workspace, pane and operation returned by the CLI. Polling verifies the assignment receipt and exact Git head. The CLI also removes verified, clean worktrees. [Native launch and stop evidence](STUDIO-LAUNCH.md) · [Pinned host API reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-host-api.md)

Git fetch and push use host Git credentials. Issue and policy reads, claim ledger mutations, PR creation, CI inspection and guarded merge queue requests use the authenticated GitHub CLI. GitHub separately enforces repository permissions. The manifest describes host API authority and the trusted execution profile. [Pinned manifest reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-manifest.md)

The sidebar displays worker snapshots and sends commands. Read-only discovery, mock host tests and manifest validation each give different evidence from a live remote mutation. For feature-by-feature evidence see [implementation status](IMPLEMENTATION-STATUS.md). For credential and worktree isolation boundaries see [security](SECURITY.md).
