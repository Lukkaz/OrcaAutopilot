# Testing and packaging

The baseline used Orca 1.4.287, Node.js 26.12.1 and npm 11.20.0. From a trusted checkout, run `npm ci` then `npm run verify`. The latter stops at the first failing stage.

| Command | What it checks |
| --- | --- |
| `npm run validate` | Orca accepts the manifest. |
| `npm test` | Node runs the plugin's mock-host tests. |
| `npm run check` | Orca renders the panel scenarios. |
| `npm run typecheck` | Orca generates SDK declarations and the pinned compiler checks the sources. |

Mock tests cover only the assertions they execute. Record live integration results separately with the host version, revision and observed effects.

## Package the committed revision

Review `git status --short` and `git ls-tree -r --name-only HEAD`. From the root of the verified commit, run `npm run build`. The command creates a ZIP in `.orca/releases/` with the manifest at its root and prints its full Git commit and SHA-256. Uncommitted edits and untracked files are excluded.

Build twice with the same Git version at the same commit and compare the printed digests. Use `tar -tf <archive.zip>` to inspect the entries. Extract to an empty folder and run `orca plugin validate <extracted-folder>`. The build creates a local artifact.
