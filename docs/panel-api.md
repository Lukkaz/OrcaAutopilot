# Panel API

The **All** view combines `dashboard.inventory` with `dashboard.overview`. Inventory provides native sessions visible to Orca. Overview reads each connected repository's local journal, validated ready issues, shared task claims, workstation reports and claimed pull requests. It verifies the checkout origin before reading the repository. Rows show observed or partial data and expose links and project navigation. Task mutations still require a project-scoped request.

For an active task, the owner can commit a bounded stage report under `progress/<issue>.json` alongside a claim renewal. Readers match its issue, execution, generation and heartbeat. A PR observation binds its number and source branch to the claim, and its checks to the current head SHA. The overview treats these reports as display evidence. The scheduler verifies its own gates before any action.

The panel calls `dashboard.get` without an argument for read-only discovery. Every field in `DashboardSnapshot` in `src/protocol.ts` is required unless marked optional. Empty collections represent no observed entries. Record unavailable discovery and its cause in readiness.

`dashboard.inventory` lists Orca project IDs and names across Git repositories, folders and hosts. It joins workspaces by project ID and counts native agents reported as working or waiting (including blocked). A missing count is null. The panel receives fresh results via `dashboard.inventoryChanged`.

On opening the panel and on `workspace.changed`, the picker uses `dashboard.workspaceProject` to resolve the focused workspace to its exact project ID. A standalone folder with no project opens **All**. A manual choice survives updates within the same active project. Returning from Orca Tasks can restore the previously expanded row. Following workspace focus preserves the running coordinator and its repository.

Each project pipeline renders **Open PRs**, **Issues** and **Merged** as three native tabs. Each tab stays selectable with zero matching rows. Counts describe observed items, and the panel omits them while repository data is unavailable. The **All** view keeps its single chronological timeline.

Activity is read-only. Each native operator command opens a single-purpose form for the current project selection. The panel subscribes to `operator.open` before sending `operator.selection` with its binding and exact project ID, GitHub name and node ID. Clearing or replacing a selection invalidates outstanding confirmations. The CLI reveals the local Autopilot panel. The worker posts a token to the previously bound caller instance and waits for `operator.accept` from the visible form. A fresh panel prompts the operator to select the repository and invoke the command again.

Mode, presence, setup, start, pause and manual sync use `operator.confirm` on explicit submission. Issue creation and ready designation include the same form intent in their existing scoped requests. A confirmation can be spent once within ten minutes. The worker checks the current project list, origin, GitHub node ID, eligibility and panel binding before acting. The underlying `dashboard.action` protocol returns a snapshot after each accepted action.

Post the full snapshot on `dashboard.changed` after changes. Use a nondecreasing revision across worker reloads and increment it on state changes so a delayed read cannot overwrite a newer event. Task stages group the dashboard while state preserves the specific worker state. Activity and audit entries are display strings ordered newest first.

The worker expects engineFor(...).action(issueNumber, action) to revalidate an advertised task action before applying it. Numeric IDs identify tracked issues. The engine supplies the available actions on each task. Manual mode permits discovery only. Supervised is the default and uses manual merge. Autonomous requires explicit selection, trusted guarded queue configuration and an observed merge queue rule on the default branch. The engine must recheck current policy before starting an autonomous run.

Active assignment rows may include an `effort` observation containing `completedUnits`, `remainingUnits`, `percentRemaining` and `observedAt`. The worker derives the percentage from the two nonnegative unit counts in the latest valid plan report. Their sum must be positive. These fields and the assignment’s own finish estimate describe one role. Branch bars use the matching repository activity row’s sub-issue totals, explicit parent completion and optional `goalEta`, an epoch timestamp for estimated parent completion. The panel rounds the remaining duration up to the next minute and expires branch evidence twelve minutes after the repository observation.

An idle, onboarded repository can change mode through `setMode`. The dashboard displays observed agent activity. Workstation presence shares the assigned count for that repository when enabled.

dashboard.tick accepts no input and returns the reconciled snapshot. It rejects unless the persisted scheduler status is Running. The worker serializes manual and timer ticks with task actions. Refresh reads current local task state while GitHub discovery refreshes in the background on a five-minute cache with jitter and exponential failure backoff.
