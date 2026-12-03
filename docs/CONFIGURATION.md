# Team configuration

Place a regular, non-executable UTF-8 JSON file at `.autopilot/config.json` on the repository's default branch. Start with [the example](../examples/config.json) and use the exact names of checks in your repository. Keep credentials in the host credential manager.

The worker-facing interface is `readConfig(repository, baseSha): Promise<TeamConfig>`. The caller supplies the full 40-character lowercase commit SHA resolved from the selected repository's default branch. The reader follows that immutable commit's tree to the config blob. A complete tree proving either the directory or file is absent selects defaults. Authentication errors, unavailable objects, incomplete trees, symlinks, malformed JSON and unsupported fields stop the read. The maximum file size is 16 KiB.

| Property | Default | Accepted values |
| --- | --- | --- |
| schemaVersion | 1 | Integer 1. All properties are optional. |
| readyLabel | ai:ready | Exact label name, 1–50 characters. Designation still requires an authorized actor. |
| requiredChecks | [] | Additional required check names, each 1–255 characters. Repository-required checks remain mandatory. |
| sensitivePaths | [] | Additional literal repository-relative files or directory prefixes. Use forward slashes. Built-in sensitive path protections remain mandatory. |
| maxConcurrency | 3 | Integer 1–30. |
| maxRemediations | 1 | Integer 0–3. Zero disables automatic repair. |
| agent | codex | codex or claude. |

Lists accept up to 100 distinct entries. Sensitive paths accept letters, digits, spaces, dots, underscores and hyphens within path components. Globs, negations, empty components and traversal are rejected. Config cannot override lease ownership, authorization, independent review, branch protection or cleanup safety. Keep the config under maintainer review and pin the run's policy to its trusted base revision.
