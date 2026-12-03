# Testing and packaging

The development environment used Orca 1.4.287, Node.js 26.12.1 and npm 11.20.0. From a trusted checkout, run `npm ci` then `npm run verify`. The latter stops at the first failing stage.

| Command | What it checks |
| --- | --- |
| `npm run validate` | Orca accepts the manifest. |
| `npm test` | Orca runs the repository tests, including mock host, policy, Git fixture and CLI tests. |
| `npm run check` | Orca renders the panel scenarios. |
| `npm run typecheck` | Orca generates SDK declarations and the pinned compiler checks the sources. |

For live acceptance, record both contenders in a claim race, author and reviewer assignments, PR head, Actions jobs, merge actor and cleanup evidence. Record every operator intervention. The completed assisted run required manual submission of a multiline review prompt and reload recovery. [Fixture evidence](IMPLEMENTATION-STATUS.md)

## Package the committed revision

Review `git status --short` and `git ls-tree -r --name-only HEAD`. From the root of the verified commit, run `npm run build`. The command creates a ZIP in `.orca/releases/` with the manifest at its root and prints its full Git commit and SHA-256. Uncommitted edits and untracked files are excluded.

Build twice with the same Git version at the same commit and compare the printed digests. Use `tar -tf <archive.zip>` to inspect the entries. Extract to an empty folder and run `orca plugin validate <extracted-folder>`. The build creates a local artifact.
