# Capabilities

Run `orca plugin inspect .` to inspect the execution level, declarations, contributions and content hash. Run `orca plugin validate .` to check the manifest against this host.

The host transpiles TypeScript and native panel components on load. A contributed status item keeps the trusted worker running while enabled. The adapters target local Git worktrees.

The picker follows Orca’s `workspace.changed` event. The worker resolves the focused workspace against `workspace.list` by ID. A standalone folder without a registered project opens **All**. Switching left-sidebar projects changes the dashboard view and preserves any running coordinator’s repository.

## Current manifest inspection

Orca 1.4.287 recognized the Autopilot sidebar and scheduler status item. The working manifest requests the following grants.

| Declaration | Access described by Orca |
| --- | --- |
| `storage:own` | Store plugin-owned data. |
| `workspace:read` | Read projects, workspaces, paths, branches, agent status and terminal metadata. |
| `workspace:write` | Open a workspace, focus a verified agent terminal, or show the native Tasks module. |
| `workspace:create` | Create local or SSH worktrees. Project setup scripts can run during creation. |
| `agent:read` | Receive agent status changes. |
| `agent:launch` | Start and resume local or SSH workspace agents. |
| `terminal:send` | Open terminals, send commands and close eligible terminals. |

## Which identity performs the work

Orca's worker API creates local worktrees with project setup skipped. The worker discovers enabled agents with `orca agent installed` and launches through `orca agent launch --environment local --surface terminal`. It records the workspace, pane and operation returned by the CLI. Polling verifies the assignment receipt and exact Git head. The CLI also removes verified, clean worktrees. [Native launch and stop evidence](STUDIO-LAUNCH.md) · [Pinned host API reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-host-api.md)

Git fetch and push use host Git credentials. Issue and policy reads, claim ledger mutations, PR creation, CI inspection and guarded merge queue requests use the authenticated GitHub CLI. GitHub separately enforces repository permissions. The manifest describes host API authority and the trusted execution profile. [Pinned manifest reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-manifest.md)

In **All → Live task pipeline**, expanding a row shows **Open agent**, **View on GitHub**, and **Orca Tasks**. Agent lookup uses the local assignment record or Orca’s recorded GitHub reference. Workstream for Orca checks the item, workspace and session again when you press the button. A row without a verifiable local target shows the agent button disabled. On Windows, a linked structured chat can be opened when its checkout has a single open agent and Orca exposes a unique sidebar row and chat tab.

The public `view.tasks` command opens Tasks. For the All timeline on Windows with Orca 1.4.287, an explicit click also uses Orca’s local accessibility controls to locate the issue or PR and verify its detail view. An item outside the visible results can leave a number filter in Tasks after successful navigation. If the desktop cannot confirm the item, use the GitHub Tasks list to select it. The GitHub button opens the row’s canonical URL in your browser. Agent dispatch remains a separate action inside Orca.

The local workstation name comes from the local row returned by `orca host list --json`. A teammate can explicitly share their Orca name in a repository heartbeat. The dashboard shows **Connected** for a named, fresh report and expires it after 30 minutes. A workstation that loses connectivity can remain visible until its last report expires.

The sidebar displays worker snapshots and sends commands. For feature-by-feature evidence see [implementation status](IMPLEMENTATION-STATUS.md). For credential and worktree isolation boundaries see [security](SECURITY.md).
