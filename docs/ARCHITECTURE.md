# Architecture

The manifest selects the worker and sidebar entry points. Orca transpiles them on load. In the starter checkout the panel sends requests with `plugin.request`. The worker registers handlers with `orca.panels.handle`, stores values with `orca.storage` and broadcasts changes with `orca.panels.post`. Worker memory can disappear on reload.

## Intended orchestration boundary

The panel presents state and relays operator intent. The worker should validate requests and reconcile ownership before effects. GitHub supplies issue, PR, review and CI evidence. Orca supplies worktrees and coding sessions. A durable run record should correlate repository, issue, lease owner, session, worktree, PR and proposed commit.

After restart or an uncertain write, reconcile external evidence before retrying. A local state transition cannot establish that a competing host released its claim or that a merge succeeded.

The current interfaces describe [dashboard requests and snapshots](panel-api.md), [pipeline state and execution adapters](pipeline-api.md) and [GitHub claim and PR operations](github-api.md). The proposed ledger uses an expected branch commit to reject conflicting writes. A successful lease check and a subsequent host action occur on separate systems.
