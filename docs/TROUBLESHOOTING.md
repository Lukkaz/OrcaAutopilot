# Troubleshooting

| Symptom | Action |
| --- | --- |
| Invalid manifest | Run `orca plugin validate .` at the plugin root. Compare the CLI version with the manifest's engine requirement. |
| git_auth_failed | Check access on the Orca host through its Git credential helper or SSH agent. |
| Approval required | Inspect source and privileges. Use the newly printed command if authorized. |
| Missing Orca types | Run `npm ci` and `npm run typecheck` to generate declarations. Inspect the first compiler diagnostic. |
| Missing edits from ZIP | Compare the working tree with HEAD. Build at the intended committed revision. |
| Stale panel | Check the installed key and version with `orca plugin list`. Inspect `orca plugin logs <plugin-key>`. For development use `orca plugin dev reload .`. |
| Uncertain run ownership or outcome | Inspect the issue, PR, proposed commit, session and worktree before retry, merge or cleanup. Preserve evidence. |
