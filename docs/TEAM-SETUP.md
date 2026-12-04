# Team setup

Autopilot is distributed from the public repository `Lukkaz/OrcaAutopilot`. Each developer authenticates to their work repository on their own Orca host.

## Local folder or release ZIP

Extract the entire ZIP into a dedicated directory. From the directory containing `orca-plugin.json`, run:

```sh
orca plugin validate .
orca plugin inspect .
orca plugin install .
orca plugin list
```

## Git install

Install the latest versioned release on each computer.

```sh
orca plugin install Lukkaz/OrcaAutopilot
```

The first install prints an approval command. Review its source and privileges before running it. Use `orca plugin update lukkaz.autopilot` for subsequent releases. Existing installations tracking `@main` use the same update command.

In Orca, open **Settings → Plugins → Git URL**, enter `https://github.com/Lukkaz/OrcaAutopilot` and review the requested access. For a fixed qualification run, pin a revision with `orca plugin install Lukkaz/OrcaAutopilot@<full-commit-sha>`. Each person signs in to GitHub CLI and their coding agent on their own host. [Upstream distribution guide](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-authoring.md)

## First shared repository

To see existing work, both developers can select the repository in the desktop dashboard as soon as Orca recognizes its local checkout. The sidebar reads GitHub issues, pull requests, reviews and checks, including changes opened with other tools. **Finish setup** adds the project to the **All** view. Starting agents, changing labels and sharing workstation presence have separate controls.

For two concurrent Autopilot assignments, both machines should run the same plugin version. A maintainer can enable `requireDisjointPaths` and optionally `issueOwnership` in the reviewed repository config. Give each issue its permitted paths and keep human-reserved areas out of those assignments. An open PR that touches another PR's files appears in the dashboard with links to both changes. Review the order of those merges with the other author. [Team policy](CONFIGURATION.md)

For the disposable pilot, run this in PowerShell on each computer with Orca Desktop 1.4.287 or newer. Each person needs write access to the disposable repository. Enter the commands from a directory where you keep local checkouts.

```powershell
gh api --hostname github.com user --jq .login
gh auth setup-git --hostname github.com
orca plugin install Lukkaz/OrcaAutopilot@main
```

For a new installation, review the capabilities and run the exact approval command Orca prints. Open the fixture on each host using the following commands. If that checkout is already present, use its existing path in the second command.

```powershell
gh repo clone Lukkaz/orcaautopilot-live-20261203
orca repo add --path (Resolve-Path .\orcaautopilot-live-20261203).Path --kind git --environment local
```

The full dashboard runs in Orca Desktop. Both machines read shared issue ownership, reported stages, PRs and checks from GitHub for repositories each has connected. A host can opt into reporting workstation presence. Native sessions outside those shared tasks appear on the Orca host that owns them. On a paired phone, Orca documents access to sessions, source control and checks. The 1.4.287 mobile navigation has no entry for a contributed Autopilot panel. [Mobile companion](https://api.onorca.dev/docs/mobile) · [Mobile navigation source](https://github.com/stablyai/orca/blob/v1.4.287/mobile/src/session/tabs/MobileSessionSidebarPlaces.tsx)

1. Add a local Git checkout with a GitHub.com `origin` to Orca on each machine. Select it in Autopilot and finish onboarding.
2. In **Settings → Inspect studio readiness**, check the reported repository, account and default branch. The report distinguishes visible approval and CI rules from missing or unreadable ones. The equivalent read-only command is `node scripts/studio-check.mjs OWNER/REPO`. Exit 3 means at least one item needs attention.
3. Create the configured ready label if missing. If no configuration file exists, the panel previews one for a reviewed PR. Add the exact names from your repository's successful PR checks to `requiredChecks`. Where CI is absent, the [operator tools](OPERATOR-TOOLS.md) generate a local workflow proposal. Have a maintainer review and merge it and confirm the jobs run. Confirm the default branch requires your expected checks and human review.
4. Choose **Supervised** and designate one issue for the first shared run. The dashboard opens on **All**, where both developers can inspect the projects and agent activity their respective Orca hosts expose. Check agent permissions under **Orca Settings → Agents**. Worktree sessions use the developer's host account.
5. Enable workstation presence on each host if you want idle machines visible. Start both coordinators and designate one small issue. One machine should own its lease. Have the other developer inspect the changed files, head and passing CI before approving on GitHub. Check issue closure, lease release and cleanup in Autopilot.

The disposable test procedure also covers simultaneous acquisition, handoff and stale-writer rejection. Use it with both accounts when the second machine is available. [Qualification commands](STUDIO-QUALIFICATION.md)

## Update and removal

For a team installation following `main`, run this on each machine:

```sh
orca plugin update lukkaz.autopilot
```

Use the actual installed key from `orca plugin list` in `orca plugin update <plugin-key>` or `orca plugin uninstall <plugin-key>`. Folder updates re-copy the source folder, so keep it accessible and replace its contents with the reviewed release first. Git branch installs follow that branch, version-tag installs track newer version tags and commit pins stay fixed. An update requesting more access requires renewed approval. Remove a development copy with `orca plugin dev unload .` from its root.

## Create and designate a task

Sign in to GitHub CLI on the operator's machine using the intended GitHub.com account. In the Autopilot sidebar, select and onboard the project. Open **Tasks** and use **Create issue** for a new task, then enter its issue number under **Designate an issue ready**. Review the full title and body and confirm. A maintainer can also use the commands below from the extracted ZIP or a checkout with Node.js 22.18 or newer. The installed plugin runs without npm. Generate a local body template, edit the outcome, acceptance criteria and scope, then create the issue. For dependencies add a line such as `Depends on: #12, #34`. Issue creation leaves it outside the ready queue.

```sh
node scripts/task.mjs template > task.md
node scripts/task.mjs create OWNER/REPO "Issue title" task.md
node scripts/task.mjs inspect OWNER/REPO 123
```

Inspect prints the open issue title, full body and revision digest. Review the displayed content, then copy that digest into the manual designation command. The ready label must already exist. Supply the repository's configured ready label as the last argument if it differs from `ai:ready`.

```sh
node scripts/task.mjs ready OWNER/REPO 123 REVIEWED_DIGEST
```

The command checks the authenticated user's repository write permission, posts a digest comment and then applies the ready label. It checks issue content before and after labeling. The digest binds repository, issue identity, title and body. GitHub handles comments and labels as separate writes. If the command reports an ambiguous outcome, inspect the actual issue, comments and labels before retry. To renew an existing designation, manually remove the ready label, review the current issue and designate its digest. Dispatch must independently verify the digest against current content and the authorizing actor.
The worker requires an unedited digest comment from the same GitHub login that applied the current label. It checks that the comment followed any prior label removal, preceded the current label event and matches the current title and body. Renew only after the prior execution has stopped and its claim is released.
