# Team setup

The private Git repository is `Lukkaz/orcaautopilot`. Configure a credential helper or SSH agent on the Orca host with read access. Inspect `orca plugin install --help` on the target host for supported source forms.

## Local folder or release ZIP

Extract the entire ZIP into a dedicated directory. From the directory containing `orca-plugin.json`, run:

```sh
orca plugin validate .
orca plugin inspect .
orca plugin install .
orca plugin list
```

## Git install

Run `orca plugin install Lukkaz/orcaautopilot`. Append `@<ref>` to select a verified version tag, branch or commit. Code-bearing installs print an approval command. Review the source and privileges before running that command.

## Update and removal

Use the actual installed key from `orca plugin list` in `orca plugin update <plugin-key>` or `orca plugin uninstall <plugin-key>`. Folder updates re-copy the source folder, so keep it accessible and replace its contents with the reviewed release first. Git branch installs follow that branch, version-tag installs track newer version tags and commit pins stay fixed. An update requesting more access requires renewed approval. Remove a development copy with `orca plugin dev unload .` from its root.
