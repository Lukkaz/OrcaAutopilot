# Troubleshooting

| Symptom | Action |
| --- | --- |
| The workstation is connected but the GitHub tabs are blank | Use a local GitHub checkout and sign in on that same computer with `gh auth login --hostname github.com`. Refresh after correcting the reported problem. The plugin checks standard desktop Git and GitHub CLI locations. If it shows a saved Orca origin, verify the registered checkout before running automation. |
| I see only my workstation | Check that both machines have registered the same GitHub repository and that each developer has write access. Private and internal repositories share automatically unless sharing was stopped. For a public repository, choose **Share workstation** on each computer. Select the individual project to see idle connected machines. |
| A teammate’s active branch has no percentage | The branch is visible from Orca session data. A percentage requires a fresh effort report for the current assignment. |
| Invalid manifest | Run `orca plugin validate .` at the plugin root. Compare the CLI version with the manifest's engine requirement. |
| git_auth_failed | Check access on the Orca host through its Git credential helper or SSH agent. |
| Approval required | Inspect source and privileges. Use the newly printed command if authorized. |
| Missing Orca types | Run `npm ci` and `npm run typecheck` to generate declarations. Inspect the first compiler diagnostic. |
| Missing edits from ZIP | Compare the working tree with HEAD. Build at the intended committed revision. |
| Stale panel | Check the installed key and version with `orca plugin list`. Inspect `orca plugin logs <plugin-key>`. For development use `orca plugin dev reload .`. |
| Uncertain run ownership or outcome | Inspect the issue, PR, proposed commit, session and worktree before retry, merge or cleanup. Preserve evidence. |

## Local diagnostic report

From the trusted plugin checkout run `node scripts/doctor.mjs`. For a redacted JSON export, run `node scripts/doctor.mjs --json > autopilot-diagnostic.json`. Shell redirection writes the chosen local file. The diagnostic itself only reads local state and invokes Git revision lookup and Orca manifest validation.

The report contains a numeric plugin version, executable presence for Node, Git, GitHub CLI, Orca, Codex and Claude, manifest validation status and local package presence. Presence does not verify authentication or agent readiness. A package marked present is a nonempty regular file with the expected name for the current commit and working manifest version. Use the packaging guide to verify its contents. Unknown means the lookup could not establish a result. Paths, repository names, commit hashes, hostnames, command output, credentials and terminal logs are excluded. No report is submitted automatically.

Run `node --test scripts/diagnostics.test.mjs` to check the export field allowlist and redaction behavior.

## Operator commands

For a fenced claim handoff, expired-claim inspection or a local CI workflow preview, see the [operator tools guide](OPERATOR-TOOLS.md).

## Reviewer opens with the prompt still in the terminal

Version 0.1.2 uses the local Orca CLI launch receipt. Check the task's workspace and terminal if the startup grace period expires. **Retry** observes the same assignment. Installed providers come from `orca agent installed --environment local --json`. If a provider is missing, check its executable and enabled state in Orca Settings. [Native launch qualification](STUDIO-LAUNCH.md)

On the Windows acceptance host, Orca occasionally opened the assigned Codex terminal with its original review prompt pasted but unsubmitted. Inspect the task's recorded reviewer workspace, terminal and HEAD. If that exact prompt is visibly waiting for submission and the agent has not begun it, submit it in the existing session. On a blocked observation, use the task's Retry control to reconcile. A new launch can duplicate an assignment. Completing review still requires the original nonce-bound receipt and the current commit. [Live operator record](LIVE-REMEDIATION.md)
