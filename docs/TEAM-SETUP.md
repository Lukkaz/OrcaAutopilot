# Team setup

Install Workstream for Orca on each Orca machine and connect a local checkout of the GitHub.com repository where your team works. You can inspect its issues, pull requests, reviews and checks before starting a coordinator. For a first assignment, one developer can run a small issue while a teammate reviews the resulting pull request on GitHub.

## Install on each machine

**Upgrading from Autopilot for Orca** — Keep the installed plugin. Run `orca plugin update lukkaz.autopilot` when the renamed version reaches the catalog. The sidebar and command palette use **Workstream for Orca**. The plugin key, local storage, `.autopilot/config.json`, Git branches and existing issue designations are unchanged.

Use Orca Desktop 1.4.287 or later, Git and GitHub CLI (`gh`). Run the commands in a terminal on the computer running Orca. On Linux outside an Orca terminal, use `orca-ide` for the Orca commands.

Install the public plugin from Orca’s built-in community catalog on each computer.

```sh
orca plugin install lukkaz.autopilot --catalog community
```

Review the publisher, repository and requested access. Workstream for Orca runs code under your host account and can launch agents, create worktrees and send terminal commands. For the first installation, run the exact approval command Orca prints, then run `orca plugin list`. Look for `lukkaz.autopilot` and its version. Earlier installations that support workstation sharing can participate. Update both publisher and viewer to see individual agents on a shared branch.

For an existing direct Git install, compare your installed version to the release shown in Orca’s community catalog. Run the catalog install command above when a newer version is listed. The plugin keeps its key and storage. On Orca 1.4.287, an install with identical content can report success and retain the direct Git source. After switching, run `orca plugin list --json` and check that the installed Workstream for Orca entry names Orca Community Plugins as its source. A folder install can have a different plugin key and separate storage.

Enable **Update plugins automatically** in **Settings → Plugins → Plugin settings** on each machine. Orca checks at startup and every six hours while running. Community releases have a 12-hour hold from first discovery. Orca verifies the pinned commit and content hash and pauses updates that request additional access for review. [Orca’s update policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md)

For a manually maintained folder installation, download the plugin ZIP asset from the [latest release](https://github.com/Lukkaz/OrcaAutopilot/releases/latest). Extract the entire ZIP into a dedicated directory, open a terminal in the directory containing `orca-plugin.json`, and run the following. Review and approve the folder installation when prompted.

```sh
orca plugin validate .
orca plugin inspect .
orca plugin install .
```

## Connect your work repository

Each developer signs in with their own GitHub.com account on their own Orca machine. Read access is sufficient to inspect repository activity. Running assignments requires repository write access and the configured agent (Codex by default, or Claude Code) authenticated and enabled on that host under **Orca Settings → Agents**.

1. If you need to sign in, run `gh auth login --hostname github.com`. Check the active login with `gh api --hostname github.com user --jq .login`. For HTTPS checkouts, `gh auth setup-git --hostname github.com` configures Git to use your GitHub CLI credentials.
2. Open a terminal in your existing project checkout. If you need a checkout, replace `OWNER/REPO` with **your work repository**, run `gh repo clone https://github.com/OWNER/REPO` and change into the cloned directory.
3. Run `git remote get-url origin` and confirm it points to the intended GitHub.com repository. If Orca does not already list the checkout, run `orca repo add --path . --kind git` from its root in a local Orca terminal.
4. Open **Workstream for Orca** with the project active in Orca. The pipeline reads GitHub automatically. The refresh button retries immediately after you fix the checkout or sign in.

## See each other’s work

Register a local checkout of the same GitHub repository on both computers. On private and internal repositories, Workstream for Orca shares a named workstation report automatically when the signed-in account has write access. For public repositories, select the project and choose whether to share. The plugin remembers the decision for that account and repository. Reading shared reports requires read access. The scheduler can stay off on both machines.

**All** shows active branches across projects. Select a project to include waiting work. A linked issue with sub-issues shows the percentage still open. Its ETA includes time through parent closure when comparable completed issues support an estimate. For an ordinary PR, Workstream for Orca can match the exact branch in this repository to its single closing issue. It estimates the time remaining until the issue closes. A range based on the latest successful checks assumes the checked commit goes on to merge. Changing the head invalidates that evidence. Waiting and blocked agents pause their timers.

**PR merge ETA** estimates how much longer a PR will take if it merges. For a PR targeting the default branch, it uses the median time remaining among past merges in this repository that lasted longer than the PR's current age. A stacked or other non-default base uses comparable history for that exact base. A verified workspace PR selection can resolve a branch shared by several PRs. When there is also an attributable issue, **Issue closure ETA** has its own clock. The progress bar reflects observed milestones. A checklist or gate can hold steady or reopen after a change. Hover over the progress bar for a known base PR, failed check or requested change. Focus the disclosure and press Enter or Space to read the same details.

Before a PR opens, Workstream for Orca can learn from locally observed working branches with a verifiable Git ref history. Its **First PR ETA** measures from the first observed work to opening a PR. It needs at least three comparable prior openings and accounts for branches still being followed. **Current turn** uses the median remaining duration from past turns by the same provider that lasted this long. With at least ten comparable turns, the progress details also include their observed 20th–80th percentile range. When evidence is insufficient, the card shows the observed stage or next milestone.

If the branch has no checklist or measured milestone percentage, a **Current turn** or **First PR** bar shows how much of that estimate has elapsed. The percentage and ETA appear together above the white bar. A turn countdown reads, for example, "≈ 22 min left". Hover over the bar for its target and range. The fill updates as time passes and can move back when a forecast gets longer. A stacked PR includes its base dependency in the progress details. If it has no usable timer or measurable progress, its bar shows a waiting state.

One repository scan reads up to 30 open PRs, 40 recently updated open issues and 12 recently updated closed issues. It uses up to 60 recently merged PRs for timing, while the pipeline’s initial merged window contains up to 20. The dashboard carries compact branch evidence separately from its recent timeline so an older active PR can keep its progress.

Merged-branch cleanup runs on each installed machine using its own Git checkout and GitHub account. It enrolls eligible repositories automatically. [Cleanup rules](BRANCH-CLEANUP.md)

The dedicated `autopilot/presence` branch contains the workstation name, installation ID, heartbeat, and each reported agent’s opaque identifier, branch, type and activity state.

Select **Manage sharing → Stop sharing** to stop publishing and remove the workstation’s current report. Teammates lose its badge on their next successful refresh. If GitHub is unreachable, the badge expires 30 minutes after the last heartbeat. Prior commits remain in Git history.

## Run one supervised assignment

Choose a repository with Issues enabled and an existing default branch. Start with one eligible issue so you can follow it from designation through cleanup.

1. In Orca’s command palette, run **Workstream for Orca: Finish read-only setup** to authorize discovery of ready issues, then **Workstream for Orca: Inspect studio readiness**. Confirm the repository, default branch and GitHub login. The report identifies the ready label, CI policy, branch protection, approval rule and required checks it can verify.
2. In GitHub, create the configured ready label if missing (default `ai:ready`). Have a maintainer submit `.autopilot/config.json` through a reviewed PR to your default branch. The panel previews a starter when the file is absent. Set `requiredChecks` to the exact check names from a successful PR in your repository. If you need CI first, generate and review a workflow proposal and confirm its jobs run. Verify that the default branch requires the intended checks and human approval. [Team configuration](CONFIGURATION.md) · [Operator tools](OPERATOR-TOOLS.md)
3. Use an existing issue or run **Workstream for Orca: Create GitHub issue**. Specify the expected result, acceptance criteria and permitted files. Run **Workstream for Orca: Designate issue ready**, enter the issue number, select **Preview issue**, review the full title and description, then select **Confirm ready designation**. This records the reviewed revision and applies the ready label.
4. Run **Workstream for Orca: Choose automation mode** and confirm **Supervised**. On the machine running the assignment, run **Workstream for Orca: Start scheduler** and confirm the displayed repository. This authorizes the coordinator to create the shared coordination branch, claim eligible issues, launch agents in worktrees and publish draft PRs. A teammate can follow reported stages, changed files and PR checks from their connected desktop.
5. Have a teammate review the diff, verify passing checks on the current PR head, approve and merge through GitHub. Check that GitHub closed the issue and that Workstream for Orca released the claim and cleaned up the worktrees.

While a scheduler runs, **Workstream for Orca: Sync scheduler** opens a confirmation for one reconciliation and **Workstream for Orca: Pause scheduler** opens a pause confirmation. If the project changes or a confirmation expires, select the project and invoke the command again.

For concurrent assignments, a maintainer can enable `requireDisjointPaths` and add an `Allowed paths` line to each issue before designation. Use `issueOwnership` for label or assignee restrictions. The desktop shows overlapping files in open PRs so their authors can coordinate merge order. Use **Workstream for Orca: Set workstation presence** to review sharing for a selected repository. [Team configuration](CONFIGURATION.md) · [Workstation presence](STUDIO-PRESENCE.md)

## Optional operator commands

Run these from an extracted plugin ZIP or Workstream for Orca source checkout with Node.js 22.18 or later. Substitute the work repository, actual issue number and reviewed digest where indicated. The installed plugin itself runs without npm.

```sh
node scripts/studio-check.mjs OWNER/REPO
```

The readiness command reads GitHub and prints the findings shown in the panel. Exit code 3 means at least one finding was missing or could not be verified.

To create an issue from the terminal, generate a template and edit the outcome, acceptance criteria and scope before running the create command. For dependencies, include a line such as `Depends on: #12, #34`.

```sh
node scripts/task.mjs template > task.md
node scripts/task.mjs create OWNER/REPO "Issue title" task.md
```

Inspect the issue and review its full contents. Use the digest printed by `inspect` to designate that revision. Append the configured ready label to the final command if it differs from `ai:ready`.

```sh
node scripts/task.mjs inspect OWNER/REPO 123
node scripts/task.mjs ready OWNER/REPO 123 REVIEWED_DIGEST
```

Designation checks write permission, posts a digest comment and applies the existing label. The worker verifies that the same GitHub login recorded the unedited digest and applied the current label to the reviewed issue revision. If the command reports an ambiguous outcome, inspect the issue, comments and labels before retrying. To renew a designation, wait for the previous execution to stop and release its claim, remove the ready label, then review and designate the current revision.

## Update or remove the plugin

Run `orca plugin list` on each machine to find the installed key. Catalog installations receive eligible releases automatically. To request the available catalog release immediately, run `orca plugin update lukkaz.autopilot`. Remove it with `orca plugin uninstall lukkaz.autopilot`. For a folder installation, replace the source folder contents with the reviewed release and use its listed key to update.

Git version-tag installations update to the newest version tag, branch installations follow their branch, and full commit pins stay fixed. Review the new approval request if an update asks for additional access.

## Live two-account qualification

Published claim tests used live GitHub storage with competing processes on one machine under one account. Acquisition, handoff and rejection of stale writes across two physical machines with distinct GitHub accounts remain to be qualified. The maintainers' separate procedure requires their private disposable fixture. Team onboarding above uses your own repository. [Implementation status](IMPLEMENTATION-STATUS.md) · [Two-operator qualification procedure](STUDIO-QUALIFICATION.md)
