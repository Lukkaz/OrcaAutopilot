# Team setup

The private Git repository is `Lukkaz/OrcaAutopilot`. Configure a credential helper or SSH agent on the Orca host with read access. Inspect `orca plugin install --help` on the target host for supported source forms.

## Local folder or release ZIP

Extract the entire ZIP into a dedicated directory. From the directory containing `orca-plugin.json`, run:

```sh
orca plugin validate .
orca plugin inspect .
orca plugin install .
orca plugin list
```

## Git install

Run `orca plugin install Lukkaz/OrcaAutopilot`. Append `@<ref>` to select a verified version tag, branch or commit. Code-bearing installs print an approval command. Review the source and privileges before running that command.

## Update and removal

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
