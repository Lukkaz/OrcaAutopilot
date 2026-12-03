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
