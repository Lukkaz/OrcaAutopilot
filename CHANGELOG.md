# Changelog

## 0.2.1

- Renamed the plugin to **Workstream for Orca** to meet the community catalog naming rule. Existing installations keep the same ID, settings, commands and history.

## 0.2.0

- Autopilot for Orca is now **Orca Workstream**. The existing `lukkaz.autopilot` installation, commands, settings, coordination records and permissions carry forward.
- Select a local GitHub project to see recent completions, merges, open work, blockers and the observation time. Compare the estimated finish range for open issues with an optional deadline in **Delivery details**.

## 0.1.41

- Opening the sidebar starts discovery immediately. Selecting a project loads its dashboard even while Orca is resolving the previous workspace.
- The dashboard shows available Orca workspaces when GitHub or agent activity is missing. Folders and remote projects show their own workspace details, including a read-only branch preview for verified paired checkouts.

## 0.1.40

- Branch progress bars have a white fill on a gray track in both themes. The primary ETA follows the percentage above the bar. An agent turn appears as a compact countdown, with its target and timing evidence available on hover or keyboard expansion.

## 0.1.39

- Branch cards show one ETA or status beside the branch progress bar. Hover over the track for CI, review, dependencies, forecast ranges, sample counts and other available estimates. Keyboard users can expand the same details.
- Linked issue checklists and PR milestones now label their percentages with the measure that supplied the bar.

## 0.1.38

- The Live task pipeline keeps its verified rows when an issue, pull request or default-branch commit changes during a read. The next refresh picks up the new work. Both the selected project and All still recheck the GitHub account, repository, access and local checkout before returning rows.
- Selecting a project while its pipeline loads refreshes the coordinator’s cached data without invalidating the pipeline’s account check.

## 0.1.37

- Branch cards in All and in individual projects now draw a progress bar for a current-turn ETA or a first-PR ETA with a known start. The label identifies the estimate, and the fill tracks the percentage of estimated time elapsed.
- A stacked PR keeps its base dependency visible. When the branch has neither measurable milestones nor a usable timer, it shows a waiting bar without a percentage.

## 0.1.36

- For verified PRs targeting the default branch, merge timing now uses the median duration of past merges in this repository that lasted at least as long as the open PR. It needs three eligible merges. A historical minute-20 replay found lower median and p80 error using this estimate. PRs targeting other base branches retain their separate history.
- The narrower timing model is recorded alongside the repository median in the prospective trial. The card continues to use current CI and review evidence for blockers and milestone progress.

## 0.1.35

- Branch cards name the event being estimated. An exact pull request can show both PR merge and issue closure. CI, review, rework and a known base PR explain progress when they hold up a merge.
- A verified Orca workspace PR selection resolves branches that appear in more than one open pull request. Both the project view and All use the same scoped evidence.
- On eligible local branches, Autopilot records the first observed working session and follows it to the first PR opening. A first-PR estimate appears once enough comparable branches in that repository have opened PRs. A working agent can also show its own current-turn estimate and, with sufficient history, an observed range.
- A live evaluation tool freezes forecasts 20 minutes after PR opening and compares them with the previous release and repository median as outcomes arrive. Experimental timing models run alongside the displayed estimate.

## 0.1.34

- Workspace changes now share one active lookup. When several changes arrive together, the panel follows the latest workspace and preserves any project selection made in the meantime.
- A hidden dashboard keeps the latest project and repository observations without repainting on every update. When the dashboard resumes after a workspace switch, it refreshes the newly focused project.

## 0.1.33

- When the picker lists checkouts on multiple machines, each choice shows its server and folder, including when both folders have the same name. The dropdown and search use the same labels. Verified alternate routes still share one choice.
- The picker uses Orca's saved names for native remote hosts. It shows the available location details when a server name or public folder label is missing.

## 0.1.32

- The project picker recognizes two verified connections to the same Orca server and a native workspace route to the same paired checkout. Separate clones keep their server and folder labels, even when two servers have the same display name.
- A disconnected or replaced registration keeps its selection separate from other checkouts. Ambiguous native IDs produce inspect-only choices. Browsing them leaves the local repository and its controls scoped to the local coordinator.
- Users with a paired checkout selected in 0.1.31 should select it again after updating. Project search recognizes the display names of verified alternate routes. Server restarts, re-pairing, and a switch between server-local and SSH registrations are covered by regression tests.

## 0.1.31

- The project picker shows one entry when multiple registrations point to the same folder on the same host. Separate checkouts with the same name get readable folder labels. Searching by a visible registration's alternate name finds the same entry. Slow filesystem lookups have a 250 ms budget per refresh.
- Reselecting a project keeps the focused registration for repository actions. Repeated workspace records resolve to their project when they agree. If they disagree, the dashboard leaves the workspace's activity unassigned.
- Large paired project directories keep distinct projects ahead of duplicate registrations. A malformed host identifier no longer hides the rest of that server's projects.

## 0.1.30

- Fixed the Live task pipeline failing to load Open PRs, Issues and Merged when a pull request has CI checks and no review, or a review and no checks. The selected project and the All projects overview now omit absent milestone data from their replies to Orca.

## 0.1.29

- Branch progress tracks required CI checks and review approvals on the current PR head. A failed check or a request for changes can stall progress while the work is repaired.
- At 20 minutes, linked-issue ETAs use comparable PR merge times, author and repository activity, and the observed delay from merge to issue closure. The [accuracy report](docs/IMPLEMENTATION-STATUS.md#author-gate-and-repository-timing-at-minute-20) compares these forecasts with the repository median on historical and live PRs.
- Branch lookup follows every page of open PRs, so a tracked branch can show its PR and forecast in repositories with more than 30 open PRs.

## 0.1.28

- Branch progress lists each active agent, including agents working on the same branch. Each row shows the ETA for the linked issue or PR, or **ETA unavailable** when a forecast is missing.
- Workstations share changed activity every two minutes and send a heartbeat every five minutes. The local workstation appears as connected after it publishes a named report with sharing enabled.
- **Stop sharing** removes that workstation’s active report from GitHub. Teammates lose its badge on their next refresh. If the removal cannot reach GitHub, the badge expires 30 minutes after the last heartbeat.

## 0.1.27

- Branch progress shows the branch and percentage above the bar, with assignment details below on the left and the ETA on the right. PR and CI status stay in the task pipeline.
- Paused assignments retain their role. The roster checks the issue state and the latest activity for the same repository before displaying a branch.
- A disconnected paired project stays selected and displays its server name until it returns. Server discovery reserves time for later servers if earlier ones time out.

## 0.1.25

- The project picker includes visible Git repositories and folders from paired Orca servers. Search by project or server name and select a registration to see where it is hosted. The local scheduler keeps its current project.

## 0.1.24

- Workstation cards show connection status. Refreshes keep existing workstation and task data visible until replacements arrive.
- Branch progress prioritizes open PRs, shows linked issue numbers before a PR opens, and filters out unassigned worktrees. Longer estimates use hours and minutes.

## 0.1.23

- The Live task pipeline keeps the same height when switching between Open PRs, Issues, and Merged, including tabs with fewer than five items. Expanded rows scroll inside the results area.

## 0.1.22

- Pressing Refresh shows a muted rotating indicator until the dashboard fields and the visible page have finished refreshing. The control becomes available again after success or failure.
- Before retiring its own merged worktrees, Autopilot now rechecks the Orca workspace instance, selected workspace, schedules, tabs and sessions.

## 0.1.21

- Branches show one percentage and one completion estimate. Comparable work still in progress contributes to the timing model. Issue completion and PR merge estimates retain their own labels.
- Working branches with progress bars appear first in **All** and individual projects, including branches on teammates’ machines.

## 0.1.20

- Branches linked to a single issue can show a range for time remaining until the issue closes. The range comes from comparable issues in the same repository and includes time spent in review and waiting to merge. An ETA appears only when there is enough recent history.
- A branch with an open PR and no linked closing issue can show **PR merge ETA**. It uses merges into the same base in the same repository. Linking a closing issue switches the estimate to issue completion.
- Previous and Next stay in place on short pages in **All** and individual projects. **Queued** has the same label and value layout as the other project totals. Hover over it to see the ordered work.
- Older active branches keep their verified goal evidence when newer items fill the timeline. Reused terminals and finished sessions drop their previous assignment’s progress.

## 0.1.19

- The project pipeline uses GitHub’s totals for open and merged PRs. Merged history loads in pages, and a refresh picks up new merges even when the repository’s overall PR count stays the same.
- Branch progress uses the same pager as the live task pipeline. A percentage represents work remaining and a completion ETA appears beneath the bar when whole-task evidence supports it.
- **Queued** opens the project’s ordered work list. Linked issues, active branches and PRs count once for the same work. **Active** counts working agents. The project shows GitHub merge queue admission separately.
- Writable private and internal repositories share workstation activity by default. Public repositories ask once per account. Developers can stop sharing from the project dashboard.
- Dashboard refresh follows demand. Idle repositories and throttled GitHub reads back off, while operator actions keep their live ownership checks.
- Verified stable version bumps on `main` publish a GitHub release for Orca’s community catalog.

## 0.1.18

- The Issues tab shows GitHub’s open-issue total. Use the five-item pager to browse beyond the first 40 issues.
- Project activity shows work on the project. Selecting a project in Orca no longer creates a feed entry, and previous selection entries disappear from the feed.
- An agent with an unreported wait reason displays **Waiting**. A workstation with a waiting or blocked agent and missing or conflicting issue links now reports incomplete coverage so peers preserve its branch.

## 0.1.17

- Install Autopilot through Orca’s built-in community catalog for automatic updates. Existing Git installations can switch in place once the catalog offers their installed version or newer.
- Peer cleanup checks defer deletion when a shared branch list is incomplete, ambiguously bound, or ahead of the local clock. A sibling checkout undergoing a Git operation is also protected.
- Native turn estimates now record completions that arrive while Orca is reading agent state.

## 0.1.16

- Assignment progress now includes a finish-time estimate based on measured work. Selected projects retain recent percentages when an agent waits or pauses. Directly launched agents can show linked GitHub sub-issue counts, an issue ETA when closures follow a steady pace, and a separately labeled forecast for the current agent turn.
- Post-merge cleanup runs automatically for eligible branches in visible local GitHub projects. It verifies branch tips, active worktrees, GitHub identity and merge evidence on each machine. [Eligibility and retention](docs/BRANCH-CLEANUP.md)

## 0.1.15

- GitHub activity starts on fresh installations using the active Orca checkout and the developer’s GitHub CLI login. Desktop tool discovery includes standard installation directories. Checkout, origin and sign-in failures show specific recovery steps.
- The project dashboard reads named peer workstations before scheduler setup. **Share workstation** lets each developer opt in to showing their Orca name, active branches and agent types for that repository. Sharing continues when switching projects.
- Both dashboards can show the same remaining-work estimate for a verified Autopilot assignment. A native session without an estimate still shows its active branch and agent.

## 0.1.14

- The project picker follows the active Orca workspace. A manual choice, including **All**, stays in place while you work in the same project.
- Project pipelines always show **Open PRs**, **Issues** and **Merged**. Browsing a page or expanding a row keeps the current tab selected as new work arrives. A failed GitHub category read displays an unavailable state.
- Workspace switches update the target of project commands. Returning from Orca Tasks rechecks the active workspace before restoring the previous row.

## 0.1.13

- Expand an item in **All → Live task pipeline** to open its linked agent, view it on GitHub or open it in Orca Tasks. The agent button is available when Orca can verify the local session. On Windows with Orca 1.4.287, the Tasks button can open the exact issue or PR and return to the expanded timeline row.
- Project pages show active branches and remaining-work estimates, five items per pipeline page and a read-only Activity feed. Background refreshes preserve selection, pagination and expanded rows.
- Nine commands in Orca’s palette group setup and scheduler actions by the selected project. Workstation owners can opt in to share their Orca workstation name with their team.

## 0.1.12

- **All** shows workstations with agents active on a branch. Each branch shows its project, agent and remaining-work estimate. Until a fresh estimate arrives, the row reads **Estimating…**.
- The live pipeline combines issues and PRs across visible local GitHub projects, ordered by the latest change to each item. Select a row for the full title and links.
- Removed the automatic readiness and permission checklist from the project sidebar. **Inspect studio readiness** remains available on demand.

## 0.1.11

- The team dashboard puts each workstation’s current agent, issue and remaining-effort estimate above the live task pipeline. Missing, stale and paused estimates have distinct states.
- Independent reviewers are matched to their own Orca terminal. When an issue changes execution, the new assignment starts with fresh progress.
- Active Orca chats appear once in the workstation roster. The footer ends at the workflow policies. Use Orca’s left sidebar to browse projects and session history.
- Expand a pipeline item to inspect its exact commit, reviews, checks and overlapping PRs. Workstation sharing and automation mode are under **Workflow policies** in the project view.

## 0.1.10

- Added the MIT License to the source and release ZIP.
- Rewrote the public installation and two-developer setup guides. Added a contributor guide and bug report form.

## 0.1.9

- The team dashboard shows GitHub activity from developers working outside Autopilot. Open a repository to see its PR authors, target branches, head checks, review state, linked issues and shared-file warnings.
- Reworked the native sidebar around team activity and review handoffs. Opening a project reads its GitHub work before scheduler setup.
- A conflicting base branch is visible even when a PR has passing checks. Repository contributors appear alongside workstation reports.
- Repositories using `story/` branches can opt into an issue-numbered branch per execution. Existing repositories retain their branch names.
- Teams can reserve disjoint file paths across participating installations and require a specific ownership label and sole assignee. Opt in through the reviewed default-branch configuration. [Configuration](docs/CONFIGURATION.md)

## 0.1.8

- Click anywhere on the project dropdown to open its alphabetical list. Type the start of a name to highlight a project, then press Enter. **Search all projects…** also finds partial names and words in any order across the full directory.

## 0.1.7

- Combined project search and selection in one editable field. Type to filter or use its chevron to browse. Picking a project closes the list and shows the selection in the same field.

## 0.1.6

- Added per-assignment remaining-effort bars to the team and project pipelines. Agents report completed and remaining units from their own plans. Work discovered during implementation, review or remediation can raise the remaining estimate.
- Updated the native dashboard layout and made reporting freshness visible. A task without an estimate still shows its observed workflow state.

## 0.1.5

- The project picker keeps **All** first and sorts project names alphabetically, including numeric names. Type to narrow the suggestions, then choose a match or press Enter. Searching preserves the running coordinator.
- Shared pipeline observations retain their issue, repository and ownership generation. Partial reads preserve available peer activity and mark missing evidence.
- Rechecked claim identity at publication and worktree removal, restricted emergency stop to the recorded workspace and pane, and revalidated independent human approval before guarded queue submission.
- Added two-operator qualification receipts for the winning GitHub commit, rejected write, ownership transfer and stale-owner checks. [Review evidence](docs/ADVERSARIAL-REVIEW.md)

## 0.1.4

- Restored the connected development team and live task pipeline to the default **All** dashboard. The project selector still lists Orca projects. The full directory opens on demand.
- Added a read-only overview of connected repositories. It joins issue ownership with GitHub pull requests, head check results and merge outcomes. Native Orca sessions carry their own source and status.

## 0.1.3

- Added **All** to the Team dashboard. It lists the projects Orca exposes and shows observed workspace and agent counts, including sessions started outside Autopilot.
- Removed configurable agent quotas and slot meters. The scheduler still verifies ownership, checks dependencies and defers work under memory pressure.

## 0.1.2

- Added repository-scoped workstation presence and native agent inventory. Studio readiness checks display the current account, branch, ready label, CI configuration and visible GitHub rules.
- Changed agent startup to native CLI prompt delivery and persisted the workspace, pane and operation receipts. Emergency stop verifies the exact pane before closing it.
- Hardened claim renewal, PR identity checks and recovery. Added a two-operator qualification tool and recorded real claim races, restart, negative review, conflict and supervised merge tests. [Studio verification](docs/IMPLEMENTATION-STATUS.md)

## 0.1.1

- Replaced the boxes icon with a linked workflow mark in the Orca tab and plugin listing.
- Reorganized the sidebar around project counters, workstation assignments, a compact task pipeline and policy status. Task details expand in place. Setup, issue tools and audit history remain accessible from the dashboard.

## 0.1.0

- Replaced the starter counter with a repository dashboard, consent and readiness checks, task state, review and CI evidence, and scheduler controls.
- Added digest-bound designation, team configuration, leased claims, isolated author and reviewer assignments, dependency scheduling and bounded remediation.
- Added guarded merge queue evaluation, recovery and cleanup checks, task creation tooling, redacted diagnostics and versioned ZIP packaging.
- Verified a two-client claim race and a live assisted PR with two successful Actions checks and an operator merge. Subsequent live runs exercised draft promotion and a failed Actions check followed by agent remediation and a fresh exact-head review. Operators completed the merges. [Fixture evidence](docs/IMPLEMENTATION-STATUS.md)
