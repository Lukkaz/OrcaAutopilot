# Team configuration

Place a regular, non-executable UTF-8 JSON file at `.autopilot/config.json` on the repository's default branch. Start with [the example](../examples/config.json) and use the exact names of checks in your repository. Keep credentials in the host credential manager.

The worker-facing interface is `readConfig(repository, baseSha): Promise<TeamConfig>`. The caller supplies the full 40-character lowercase commit SHA resolved from the selected repository's default branch. The reader follows that immutable commit's tree to the config blob. A complete tree proving either the directory or file is absent selects defaults. Authentication errors, unavailable objects, incomplete trees, symlinks, malformed JSON and unsupported fields stop the read. The maximum file size is 16 KiB.

| Property | Default | Accepted values |
| --- | --- | --- |
| schemaVersion | 1 | Integer 1. All properties are optional. |
| readyLabel | ai:ready | Exact label name, 1–50 characters. Designation still requires an authorized actor. |
| workflowLabels | absent | Opt in to workflow status labels. An empty object selects suggested names. |
| requiredChecks | [] | Additional required check names, each 1–255 characters. Repository-required checks remain mandatory. |
| sensitivePaths | [] | Additional literal repository-relative files or directory prefixes. Use forward slashes. Built-in sensitive path protections remain mandatory. |
| maxConcurrency | 3 | Integer 1–30. |
| maxRemediations | 3 | Integer 0–3. Zero disables automatic repair. |
| agent | codex | codex or claude. |
| roleAgents | {} | Set implementation, review or remediation independently to codex or claude. A fixed role takes precedence over the issue preference. |
| providerCaps | 2 per provider | Maximum simultaneous assignments per provider in this local run, integer 1–30. Local launch capacity also allows at most one assignment per available CPU and per GiB of currently free RAM. Repository and local task limits still apply. |
| guardedQueue | absent | Trusted check identities and designated human reviewers for optional GitHub merge queue submission. |

Lists accept up to 100 distinct entries. Sensitive paths accept letters, digits, spaces, dots, underscores and hyphens within path components. Globs, negations, empty components and traversal are rejected. Config cannot override lease ownership, authorization, independent review, branch protection or cleanup safety. Keep the config under maintainer review and pin the run's policy to its trusted base revision.

## Issue metadata

Issue descriptions accept optional single-line metadata. Example:

```text
Priority: high
Agent preference: claude
Allowed paths: src/payments, tests/payments
Risk: medium
```

Priority orders eligible tasks as urgent, high, normal (default), then low, with the lowest issue number first within a priority. Dependencies and capacity still gate dispatch. Agent preference applies to implementation when the provider is already named in trusted configuration. Allowed paths are case-sensitive literal repository-relative file or directory names. Every outgoing commit, including intermediate additions and deletions, must stay inside those paths. Sensitive path restrictions still apply. Risk accepts low, medium or high. High risk requires a manual GitHub merge. Changing metadata changes the designated issue digest.

## Guarded merge queue


The normal run uses supervised merge. To permit automated queue submission, maintainers can add a policy like the following to the trusted default branch. Replace the example login, check name, app ID and workflow ID with the repository's values. A developer must also select autonomous mode locally when starting the run.

```json
{
  "guardedQueue": {
    "humanReviewers": ["example-maintainer"],
    "checks": [{ "name": "test", "appId": 15368, "workflowId": 123456 }]
  }
}
```

List the check-run names and enforcing app IDs from the branch's active required-status-check rules. For GitHub Actions, provide the numeric workflow ID and use a successful pull-request workflow. Each configured check must resolve to exactly one successful run on the approved head. Queue entries also rely on the team's merge-group CI. Autopilot cannot provision these checks or rules.

The base must have a merge queue and active rulesets that enforce check identities, dismiss stale approvals and require approval of the last push. The caller must be able to see each ruleset's empty bypass list. A designated reviewer with a GitHub user account must approve the exact head independently of the PR author and coordinator. Sensitive changes require manual merge. A run pauses queue submission when its trusted policy changes. Missing approval leaves it polling.

The worker verifies its lease, reserves the PR and head on the coordination branch using compare-and-swap, then asks GitHub to enqueue that head. Queue acceptance starts observation. Cleanup requires the approved head to be observed as merged. After an ambiguous result, inspect the queue and the retained `merge-intents/<pr>/<head>.json` record. A repeated reservation suppresses another enqueue. A human can complete a verified PR through the repository's normal review process.

## Dashboard storage migration

On first access the worker atomically upgrades the selected legacy record at `dashboard.v1` to schema version 2 in the same plugin storage key. The original project keeps its GitHub origin consent, scheduler status, audit, mode, concurrency and revision. Older records without mode or concurrency receive Supervised mode and three slots. The worker rejects unknown versions and inconsistent scheduler ownership before dispatch.

Each Orca project keeps its own profile, even when two projects point to the same GitHub repository. Selecting a new project starts with onboarding. Returning to a previous project restores its profile. Dashboard task IDs are opaque and scoped to the Orca project and repository. Refresh a panel opened before the migration to obtain current task IDs.

While the selected scheduler is running, paused or blocked, project switching is locked. Emergency stop targets that coordinator. Stop it before selecting another project. This preserves a single active coordinator for this local plugin installation.
