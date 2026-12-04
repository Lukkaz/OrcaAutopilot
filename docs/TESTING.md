# Testing and packaging

The development environment used Orca 1.4.287, Node.js 26.12.1 and npm 11.20.0. From a trusted checkout, run `npm ci` then `npm run verify`. The latter stops at the first failing stage.

| Command | What it checks |
| --- | --- |
| `npm run validate` | Orca accepts the manifest. |
| `npm test` | Orca runs the repository tests, including mock host, policy, Git fixture and CLI tests. |
| `npm run check` | Orca renders the panel scenarios. |
| `npm run typecheck` | Orca generates SDK declarations and the pinned compiler checks the sources. |

For live acceptance, record both contenders in a claim race, author and reviewer assignments, PR head, Actions jobs, merge actor and cleanup evidence. Record every operator intervention. An early pilot needed manual prompt submission. A later frozen build completed both agent assignments unattended, followed by a human merge and verified cleanup. [Frozen pilot](STUDIO-FROZEN.md) · [Fixture evidence](IMPLEMENTATION-STATUS.md)

## Package the committed revision

Review `git status --short` and `git ls-tree -r --name-only HEAD`. From the root of the verified commit, run `npm run build`. The command creates a ZIP in `.orca/releases/` with the manifest at its root and prints its full Git commit and SHA-256. Uncommitted edits and untracked files are excluded.

Build twice with the same Git version at the same commit and compare the printed digests. Use `tar -tf <archive.zip>` to inspect the entries. Extract to an empty folder and run `orca plugin validate <extracted-folder>`. The build creates a local artifact.

## Residual live acceptance matrix

| Scenario | Local evidence | Live evidence still needed |
| --- | --- | --- |
| Delayed or missing provider startup | An absent Orca agent waits during the 90-second launch grace period. An expired assignment stops for reconciliation. | Delay detection and recovery for both Codex and Claude after host restart. |
| Restart during PR publication | The recovery decision compares stored PR number, execution branch head and open PR head. Conflicting identities stay pending. | Interrupt each remote write and local checkpoint on two independent hosts. Check that only one PR and assignment survive. |
| Review or CI repair | Negative review launches repair and independent re-review. Repeated failing check names and outcomes on a repaired head stop further attempts. | PR 9 exercised real CI failure and repair. PR 18 exercised a real negative review followed by a repair and fresh approval. [CI repair](LIVE-REMEDIATION.md) · [Review repair](STUDIO-CONFLICT.md) |
| Conflicted PR | A DIRTY open PR blocks before queue submission. Retry preserves evidence and rechecks the head. | PR 18 became DIRTY. A linear replacement in PR 20 received fresh review and CI. Live GitHub reads fed the production gate. The engine test simulated ownership. [Conflict fixture](STUDIO-CONFLICT.md) |
| Capacity and contention | Local tests exercise competing claims and simultaneous same-provider assignments above 30. | Measure sustained multi-host work with real provider throttling and lease expiry. |
| Guarded merge and cleanup | Tests cover queue eligibility, receipt checks and workspace identity. | Guarded queue stays mock-tested by request. Live supervised cleanup and partial-removal reconciliation are recorded in [implementation status](IMPLEMENTATION-STATUS.md). |
