# Panel API

The panel calls `dashboard.get` without an argument for read-only discovery. Every field in `DashboardSnapshot` in `src/protocol.ts` is required unless marked optional. Empty collections represent no observed entries. Record unavailable discovery and its cause in readiness.

`dashboard.inventory` lists Orca project IDs and names across Git repositories, folders and hosts. It joins workspaces by project ID and counts native agents reported as working or waiting (including blocked). A missing count is null. The panel opens in All and receives fresh results via `dashboard.inventoryChanged`. Inventory selection works while a coordinator runs. Scheduling and task actions belong to the selected coordinator's project.

`dashboard.action` accepts the discriminated `DashboardAction` union and returns the resulting snapshot. The panel offers only enumerated repositories, modes, global controls and per-task actions. The worker must validate every request against current state and permissions. Reject unavailable operations with a user-facing reason. Selecting a repository and finishing onboarding are separate actions. Starting automation requires an explicit start action.

Post the full snapshot on `dashboard.changed` after changes. Use a nondecreasing revision across worker reloads and increment it on state changes so a delayed read cannot overwrite a newer event. Task stages group the dashboard while state preserves the specific worker state. Activity and audit entries are display strings ordered newest first.

The worker expects engineFor(...).action(issueNumber, action) to revalidate an advertised task action before applying it. Numeric IDs identify tracked issues. The engine supplies the available actions on each task. Manual mode permits discovery only. Supervised is the default and uses manual merge. Autonomous requires explicit selection, trusted guarded queue configuration and an observed merge queue rule on the default branch. The engine must recheck current policy before starting an autonomous run.

An idle, onboarded repository can change mode through `setMode`. The dashboard displays observed agent activity. Workstation presence shares the assigned count for that repository when enabled.

dashboard.tick accepts no input and returns the reconciled snapshot. It rejects unless the persisted scheduler status is Running. The worker serializes manual and timer ticks with task actions. Refresh reads current local task state while GitHub discovery refreshes in the background on a five-minute cache with jitter and exponential failure backoff.
