# Cleanup of independently created branches

With workspace read/write and private storage permissions, Workstream for Orca periodically examines visible local Git projects registered in Orca. The first successful identity check enrolls a checkout and records a GitHub time boundary. Collection starts with pull requests merged **after** that boundary. The installation, Orca project, checkout identity, GitHub repository ID and authenticated viewer determine the scope. A checkout or account change requires a fresh baseline. The repository's emergency stop suspends collection.

## Which branches qualify

A pull request must belong to the authenticated developer, originate in the same repository, and have merged into the current default branch. The collector compares the PR's recorded head with its final source commit and verifies that its merge commit is in the current default branch's history. This works with branch names chosen by the developer.

The local checkout must have a direct branch at exactly the source commit with one upstream configuration naming `origin` and the same remote branch. A branch with a different tip, an untracked namesake, a fork, a reused PR head name or a restored PR branch is retained. Default, conventional integration and release names, Workstream for Orca's coordination and presence namespace, and managed worktree branch names are excluded.

An open PR using the branch as its source or target blocks collection. GitHub's protection flag, classic branch protection and active repository or organization rules can also block it. When the remote ref has already disappeared, the collector checks rules for the branch name and retains local copies if a classic protection pattern could match. GitHub supports querying active rules for a branch name before or after that ref exists. [GitHub branch rules API](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)

If the rules API is unavailable for a live branch, the collector requires GitHub's unprotected-branch list to explicitly include its exact name and SHA with `protected: false`. It searches up to three pages of 100 branches. A successful leased deletion can carry that evidence forward to the immediate local check for the same source SHA. Another checkout or a later pass must establish its own evidence. [GitHub list branches API](https://docs.github.com/en/rest/branches/branches#list-branches)

## What changes

- **Remote branch.** The collector verifies the checkout, GitHub identity, workstation occupancy, current PR evidence and source SHA before issuing a single HTTPS Git push. An explicit expected-SHA lease rejects a changed remote tip. The push runs in a temporary empty repository using the GitHub CLI credential helper.
- **Local branch.** When the remote ref is gone, each eligible checkout can independently delete its exact tracked local branch. Its source commit must still be reachable from the local default branch. A squash or rebase that leaves unique source history therefore preserves that local ref. Git verifies the old tip and the retained history in the deletion transaction.
- **Remote-tracking ref.** The same local transaction removes the cached `refs/remotes/origin/<branch>` if the usual origin mapping points there and the direct ref still holds the proven SHA. A different cached tip, a symbolic ref, or an ambiguous or custom mapping preserves the cache. Existing branch configuration stays in place. The collector does not run a general prune.
- **Worktrees.** Every attached worktree in the clone is checked. An occupied candidate, missing worktree, ongoing rebase, bisect or ambiguous worktree state prevents collection. Local deletion verifies the selected checkout's HEAD and holds Git verification locks on the other observed HEADs. All worktree files, staged changes, ignored files and untracked files stay in place.

GitHub PR state, protection, local workspace occupancy and the remote ref live in different systems. Each check observes current state, and the lease makes the tip comparison atomic on the Git server. A newly opened PR or a new checkout can still race the final observation. An offline or unregistered clone can have unpushed work that other machines cannot see.

Before a remote deletion, Workstream for Orca reads the branch activity shared for that repository. A recent report naming the branch keeps the ref. An incomplete report, an unreadable response or a peer heartbeat ahead of the local clock also defers deletion for that pass. The dashboard can still display the rows a peer successfully observed. A detached Git operation in another registered checkout of the same repository also holds deletion. When the presence branch is absent, the local and GitHub checks still run. Offline and unshared workstation activity is outside this check.

During a rolling upgrade, branch reports from older versions remain visible. A 0.1.17 collector defers remote deletion while a recent shared report has no completeness flag. Upgrade both workstations for the same protection in both directions.

## Scan limits and receipts

Each pass examines at most 100 recently updated merged PRs in four pages. Older PRs outside this window can remain uncollected. The collector also retains candidates when proof is incomplete, when a clone has more than 32 worktrees, or when Git cannot verify HEADs transactionally. A failed read or lease yields a partial receipt. After a successful remote deletion and a failed local check, a later pass can still finish the local cleanup.

Receipts report eligible PRs examined, local and remote deletions, retained candidates and incomplete scans. They contain no branch names or credentials. Collection does not require a running issue pipeline.

## Verification

On December 4, 2026, two consecutive runs of the Windows collector against disposable GitHub PR #42 verified local and remote cleanup. The first removed only the merged source branch at `15622f6`. The second made zero changes. Before-and-after ref snapshots confirmed that the default branch stayed at `484fc75` and all unrelated refs were preserved. The remote-tracking ref change added afterward was verified separately with temporary Git repositories.

On the working tree based on `c5c0746`, `orca plugin test <disposable collector test directory>` exercised the collector on Windows with Orca 1.4.287, Node 26.12.1 and Git 2.56.0.windows.4. The fixture used GitHub API responses supplied by the tests and performed real Git pushes and ref transactions against temporary repositories. The tests observed both successful deletions, cleanup in a second clone, and preservation of occupied, unrelated, protected or concurrently moved refs.


## Retirement of local Orca workspaces

The issue pipeline retires its own recorded author and review worktrees after GitHub confirms the approved PR head merged. Before removing either worktree, it checks both. It checks the individual workspace again before removal and uses the stable local Orca instance identity saved in the cleanup journal. The existing recovery path confirms absence in Orca, Git and the filesystem before marking removal complete.

Workstream for Orca holds removal for the focused workspace, pinned, archived or paused workspaces, child worktrees, browser tabs, unrelated visible sessions, and any existing-workspace automation that targets the checkout, including a disabled schedule the operator might resume. A terminal waiting after a completed assignment needs the journaled completion evidence and matching observed turn. Changed heads, dirty or ignored files, hidden index entries and unfinished Git operations also hold removal. These independent reads and the native removal are separate calls. A newly opened tab or a schedule created after the last read can race removal.

### Independently created worktrees on Orca 1.4.287

The desktop offers a project-specific **Workspace cleanup** policy. Its custom rules include **Delete merged workspaces**. That rule evaluates merge evidence and activity. It cannot require an independently completed goal, exclude a future workspace automation, or preserve all user sessions. The **Delete finished automation workspaces** and **Delete released orchestration worker workspaces** options are separate deletion reasons. A released worker alone cannot establish that the workspace's goal finished.

The installed CLI supports these local commands:

| Command | Observed scope |
| --- | --- |
| `orca workspace cleanup preview --environment local --json` | Reports each workspace and the configured rules' decision. |
| `orca workspace cleanup run --environment local --json` | Rechecks candidates and applies the enabled rules host-wide. The command accepts no workspace selector or expected preview token. |
| `orca workspace cleanup report --environment local --json` | Reports previous runs and the next scheduled run. |
| `orca worktree rm --environment local --worktree identity:wt2:local:<instance> --json` | Removes one exact workspace. The interface has no expected goal, session, editor-buffer or schedule condition. |

Native automatic cleanup checks unsaved editor buffers internally. The plugin host exposes no equivalent background editor inventory or conditional per-workspace cleanup. The CLI guide also documents that terminal agents slept mid-turn can be absent from `agent list`. An empty list therefore cannot authorize deleting an independent workspace. The independent branch collector keeps occupied worktrees, including ones completed before installation. Workstream for Orca adds no background polling for them.

For a settled orchestrated worker, `orca orchestration worker-release` can release dispatch-owned resources according to custody and liveness. Its receipt describes worker resources, not workspace deletion. The installed desktop's workspace archive support flag is false. Project hiding, external-worktree visibility and the sidebar's sleeping-workspaces toggle affect a broader sidebar scope.

### Windows disposable fixtures, December 4, 2026

Tested from the worktree based on `43d313f` on Windows build 26300 with Orca 1.4.287, Git 2.56.0.windows.4 and Node 26.12.1. Both temporary worktrees were created in the disposable `orcaautopilot-live-20261203` project using `orca worktree create --environment local --repo id:<fixture-repo> --name <probe> --branch <probe> --base-branch main --no-parent --setup skip --json`. Their base was `1b6de846`. No remote writes were needed.

- On `retirement-probe-68971efc`, setting the native board status to `completed` left cleanup preview at `keep / rules-off`. The report returned an empty run history and no next run. Exact-instance `worktree rm` refused the untracked `probe.txt` and preserved it. After deleting only that sentinel, exact-instance removal succeeded even with a disabled weekly automation targeting the workspace. The automation still referred to its removed target and was then removed from the fixture.
- On `retirement-guard-2074bf84`, the production retirement check used live local CLI responses. It refused the disabled weekly automation and returned the exact stable instance only after that automation was removed. Native removal then returned `removed: true` and the path disappeared. These probes exercised the native guards and removal separately from GitHub merge verification. No host-wide cleanup run or policy change was performed.
