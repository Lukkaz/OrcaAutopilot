# Release smoke verification

## Studio release 0.1.2

The Windows source verification for 0.1.2 passed Orca manifest validation, 151 runner tests in 27 files, a separate invocation of the 12 operator CLI tests, native panel rendering (36 elements in the fresh scenario), and TypeScript. The two counts include overlapping CLI tests. The locked development install reported zero npm audit findings. The release source adds documentation to code commit `90b0f03`.

The native readiness RPC was exercised on the disposable repository with its coordinator stopped. The frozen live pilot and the tested source fingerprints are recorded in [studio pilot verification](STUDIO-FROZEN.md). Compare the full revision and SHA-256 printed by `npm run build` when distributing the ZIP. Install the reviewed Git revision from the private repository for a consistent plugin key on both hosts.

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

The release verification uses the locked npm toolchain, the host's manifest validator, its native test and panel runners, TypeScript, and the operator CLI tests. It then builds the committed tree twice, checks the archive paths and blob contents against Git, and repeats the host tests and panel check on the extracted source. The distribution smoke test installs the exact private Git commit and captures the installed sidebar. Live fixture runs and their operator interventions are recorded separately in [implementation status](IMPLEMENTATION-STATUS.md).
