# Panel API

The panel calls `dashboard.get` without an argument for read-only discovery. Every field in `DashboardSnapshot` in `src/protocol.ts` is required unless marked optional. Empty collections represent no observed entries. Record unavailable discovery and its cause in readiness.

`dashboard.action` accepts the discriminated `DashboardAction` union and returns the resulting snapshot. The panel offers only enumerated repositories, modes, global controls and per-task actions. The worker must validate every request against current state and permissions. Reject unavailable operations with a user-facing reason. Selecting a repository and finishing onboarding are separate actions. Starting automation requires an explicit start action.

Post the full snapshot on `dashboard.changed` after changes. Use a nondecreasing revision across worker reloads and increment it on state changes so a delayed read cannot overwrite a newer event. Task stages group the dashboard while state preserves the specific worker state. Activity and audit entries are display strings ordered newest first.
