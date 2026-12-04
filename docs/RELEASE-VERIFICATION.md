# Release smoke verification

## Public release 0.1.9

On Windows with Orca Desktop 1.4.287 and Node 26.12.1, `npm ci` and `npm run verify` passed on `e5ed6a6a3f3d9f1885cf0578c1defe14aa75f30b`. The run reported 246 passing Orca tests, 18 passing operator tests, four rendered panel scenarios and a successful TypeScript check. `orca plugin update lukkaz.autopilot` upgraded the installed desktop plugin from 0.1.8 to 0.1.9. The installed sidebar showed two GitHub contributors and three conflicting PRs with their current-head checks.

The released ZIP contained 124 files, passed archive integrity checking and was accepted by Orca's manifest validator after extraction. Its SHA-256 is `d4ab0e1156872821dbf189012621f1fa439065dd2b76d6c75f21451f62b9d901`. [Tagged release and ZIP](https://github.com/Lukkaz/OrcaAutopilot/releases/tag/v0.1.9) · [GitHub packaging run](https://github.com/Lukkaz/OrcaAutopilot/actions/runs/47235683564)

## Studio release 0.1.2

The Windows source verification for 0.1.2 passed Orca manifest validation, 151 runner tests in 27 files, a separate invocation of the 12 operator CLI tests, native panel rendering (36 elements in the fresh scenario), and TypeScript. The two counts include overlapping CLI tests. The locked development install reported zero npm audit findings. The release source adds documentation to code commit `90b0f03`.

The native readiness RPC was exercised on the disposable repository with its coordinator stopped. The frozen live pilot and tested source fingerprints are recorded in [studio pilot verification](STUDIO-FROZEN.md). Compare the full revision and SHA-256 printed by `npm run build` when distributing the ZIP.

## Earlier release evidence

On December 3, 2026, the Windows smoke test built commit `22ab5af1e5da6d37942be71443289966240330a9` from a clean, detached local clone. Concurrent working-tree edits were excluded. The toolchain was Orca 1.4.287, Git 2.56.0.windows.4, Node.js 26.12.1 and npm 11.20.0.

| Check | Observed result |
| --- | --- |
| Two consecutive `npm run build` invocations | Both produced `autopilot-0.1.0-22ab5af1e5da.zip`, 97,666 bytes, SHA-256 `b3b6053732a038b5c60bde0c50b509ed02697890832b74990032af8d54efd328` in the host's Eastern time zone. |
| Archive contents | The manifest was at the root. All 54 file paths and their uncompressed bytes matched Git's tree and blob IDs. |
| `orca plugin validate <extracted-folder>` | Accepted the unchanged extracted manifest and its declared capabilities. |
| `orca plugin test <extracted-folder>` | All 86 tests in 12 files passed using Orca's local test runner. These include mock hosts and local Git fixtures. |
| `orca plugin check <extracted-folder>` | The fresh dashboard scenario rendered 26 elements. |
| Local folder installation | A second extraction with a unique manifest ID installed after fingerprint approval. Orca listed `local.autopilot-smoke-30df3f42` as running and non-dev. Its uninstall returned `removed: true`. The preexisting `local.autopilot` dev instance and `lukkaz.autopilot` installation remained listed as running. |

The install fixture changed only the manifest ID and used fresh plugin storage. No scheduler or GitHub operation was requested. The unchanged ZIP received validation, tests and rendering checks. This smoke test covers this commit on Windows. Repeat it against the final release commit.

## Reproducing the archive digest

Git for Windows recorded local time in ZIP entry headers. With the default Eastern time zone, the first entry recorded 16:08:38. With `TZ=UTC`, it recorded 21:08:38. The UTC archive produced SHA-256 `7452b900ba63114f3ea74f396c642a745c74dac9dc55e48c3be3c54ee0479e45` with either `core.autocrlf=true` or `false`. Restoring the host time zone reproduced the original Eastern digest.

The release builder now sets `TZ=UTC` for every Git invocation. Compare two builds of the same commit with the same Git version, then validate and run the tests from a fresh extraction. A second operating system was not exercised in this run.

## Release candidate checks

For a new candidate, run the locked toolchain, validate the manifest, render and test the panel, typecheck, and run the operator CLI tests. Build the committed tree twice, compare the archive against Git, and repeat verification from a fresh extraction. For a distribution smoke test, install the candidate through Orca and capture the installed sidebar. Record which checks actually ran in the release notes. [Live fixture evidence](IMPLEMENTATION-STATUS.md)
