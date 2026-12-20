# Workstream for Orca

Workstream for Orca is an independent Orca Desktop plugin for developers who share a GitHub repository. Open the sidebar to see who owns each change, which pull requests touch the same files, and what needs review. When you delegate an issue, Workstream for Orca can claim it across machines, run a coding agent in its own worktree, open a draft PR and follow its reviews and checks.

## Install

In Orca Desktop, open **Settings → Plugins** and search for **Workstream for Orca** in **Orca Community Plugins**. Earlier releases may appear as **Autopilot for Orca** or **Orca Workstream**. All three names use `lukkaz.autopilot`. Existing catalog users can update in place with `orca plugin update lukkaz.autopilot`. Keep the existing installation to retain its settings and history.

Run this on the computer running Orca Desktop **1.4.287 or later**. Review the access request and run the approval command Orca prints.

```sh
orca plugin install lukkaz.autopilot --catalog community
```

Open **Workstream for Orca** in Orca’s right sidebar. Its project picker follows the active workspace in Orca’s left sidebar. You can still choose **All** or browse another project manually. That choice stays in place until you switch to a different project on the left.

The picker lists visible projects from paired Orca servers by project and server name. Separate checkouts of the same GitHub repository have their own choices in both the dropdown and search, for example `Atlas (Laptop · atlas)` and `Atlas (Studio · atlas)`. Routes that Orca can verify lead to the same folder on the same server share a picker entry.

When GitHub activity is missing, Workstream for Orca shows available Orca workspaces for the selected project. Selecting a verified checkout on a paired server reads its workspace count and up to four branch names. The GitHub dashboard and scheduler use projects with a local checkout. GitHub activity requires a GitHub.com `origin` and a GitHub CLI (`gh`) login with read access.

For automatic updates, leave **Settings → Plugins → Plugin settings → Update plugins automatically** on. Orca checks at startup and every six hours. A new community release becomes eligible after Orca’s 12-hour hold. Updates that need more access wait for review. [Orca’s update policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)

**Already installed with `Lukkaz/OrcaAutopilot`?** Run the catalog install command above when the community listing offers a newer release. On Orca 1.4.287, reinstalling identical content can leave the direct Git source in place. On Linux outside an Orca terminal, use `orca-ide` for Orca commands. [Team setup and migration](docs/TEAM-SETUP.md#install-on-each-machine) · [Latest release and ZIP](https://github.com/Lukkaz/OrcaAutopilot/releases/latest)

Installing or updating also starts periodic cleanup for eligible merged branches in visible local GitHub projects. Each checkout starts with a prospective baseline. The collector verifies GitHub and local Git state before deleting a ref, and keeps checked-out or changed branches. [Branch cleanup and eligibility](docs/BRANCH-CLEANUP.md)

## What the team sees

Select a local GitHub project to see **Delivery**. The timestamp shows when GitHub was checked. The panel lists open issues and PRs, known dependencies and the latest observed outcome. **Delivery details** separates completed issues and merged PRs from other closures. Use the task pipeline for the full pages of current work.

The date range estimates when the current open issues could finish if the team keeps its recent pace. It compares two 14-day periods and requires at least two completed issues in each. Every issue counts equally, new work is excluded and a PR merge alone does not count as an issue completion. Missing coverage, stale observations and known blockers can prevent a range.

Enter an optional deadline as `YYYY-MM-DD` in **Delivery details**. The comparison uses the end of that day in UTC. A date before the range has high risk, a date within it is at risk, and a date at or after the upper bound has low risk. These labels compare scenarios and do not measure probability. The date stays in the panel and clears when the project or account changes. A failed read hides the comparison until the same account and repository are verified again.

Choose **All** for active branches or select a project to include waiting work. Working branches with measurable progress appear first. A linked issue shows the percentage of its sub-issues still open, or the estimated percentage of calendar time left until closure. A completed issue shows **0%**. **ETA** refers to issue completion. **PR merge ETA** refers to a pull request with no linked closing issue. Each bar shows one percentage. Historical estimates use comparable work in this repository that was still open at the same age or CI milestone. Waiting work pauses its estimate.

Register the same GitHub repository in Orca on each developer’s machine. **Branch progress** shows one row per reported agent, including agents on the same branch. Machines send changed activity every two minutes and a heartbeat every five minutes. Hover over a progress bar or expand its details to inspect the estimate. When timing evidence is missing, the branch shows its observed stage or next milestone.

Sharing defaults on for writable private and internal repositories. On a public repository, choose **Share activity** or **Keep private**. A workstation appears under **Connected development team** once its named report arrives. [Team setup](docs/TEAM-SETUP.md)

The pipeline below combines issues and PRs from visible local GitHub projects, newest update first. Expand a row to open its linked local agent, view it on GitHub or find it in Orca Tasks. On Windows with Orca 1.4.287, the Tasks button can open the exact issue or PR. Select a project for its active branches, contributors, checks and reviews.

| In the sidebar | What it tells you |
| --- | --- |
| **Connected development team** | See the workstation, active branch and agent doing the work. |
| **Queued** | Count distinct work items. Hover over the label or count to see the project’s ordered queue. Dependencies, checks and overlapping changes affect the order. |
| **Active** | Count agents currently working on the selected project. Two agents helping on one branch can contribute two agents and one queued work item. |
| **Live task pipeline** | See GitHub’s totals for open PRs, open issues and merged PRs. Page through merged history or open an item for its checks, reviews and associated Orca task. |
| **Shared files** | Follow links between open PRs touching the same files on the same base branch. This includes PRs created outside Orca. |
| **Agent progress** | See the share of a linked issue’s checklist remaining and an estimated time to issue completion when comparable history is available. |

<img src="docs/images/studio-sidebar.png" alt="Two workstations report branch progress. The keyboard navigation branch shows 89% remaining. Beneath the bar, Studio web, Codex and issue 16 appear on the left, with an ETA of 18 minutes on the right." width="360">

*The native All view with two fictional projects.*

## Run an issue together

1. **Connect the repository.** Each developer opens their own checkout in Orca and uses their own GitHub and coding-agent accounts. For scheduling, use a repository with write access, Git, and an authenticated Codex or Claude Code installation.
2. **Set the team’s rules.** Select the repository in Workstream for Orca. From Orca’s command palette run **Workstream for Orca: Finish read-only setup**, confirm the repository, then run **Workstream for Orca: Inspect studio readiness**. A maintainer adds the actual required CI check names to `.autopilot/config.json` on the default branch and creates the configured ready label. Teams can require a sole assignee and reserve the **Allowed paths** listed on each designated issue. [Example configuration](examples/config.json) · [Configuration reference](docs/CONFIGURATION.md)
3. **Designate one issue and start in Supervised mode.** Use **Workstream for Orca: Designate issue ready** to review and authorize the issue’s current content. Use **Workstream for Orca: Choose automation mode** to select Supervised, then **Workstream for Orca: Start scheduler** to review and confirm the start for that repository. The shared GitHub claim gives one participating installation ownership.
4. **Review and merge.** The implementation agent works in a separate worktree. An independent agent reviews the proposed commit, and Workstream for Orca monitors the repository’s existing checks. A teammate can merge the reviewed head on GitHub under the team’s rules. Workstream for Orca then verifies the merge and checks the worktree before cleanup.

There is no hosted Workstream for Orca service. The trusted worker runs under the local OS account and uses the Git and GitHub credentials available there. Worktrees isolate checkouts under that account. Review the permissions before enabling automation on a studio machine. [Security model](docs/SECURITY.md)

## Compatibility and verification

The live supervised pilot used Windows, Orca Desktop and Codex. It exercised issue claiming, draft PR creation, independent review, CI, a human merge and cleanup. Separate clients also exercised GitHub claim contention under one login. Live qualification across two physical computers with distinct accounts remains open. Optional autonomous merge-queue admission has deterministic test coverage. [Release verification](docs/RELEASE-VERIFICATION.md) · [Live pilot](docs/STUDIO-FROZEN.md) · [Coverage and limits](docs/TESTING.md)

## Help and development

- [Troubleshooting](docs/TROUBLESHOOTING.md) and [bug reports](https://github.com/Lukkaz/OrcaAutopilot/issues/new?template=bug_report.yml)
- [Contributing and running the tests](CONTRIBUTING.md) and [architecture](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md) and [MIT License](LICENSE)
