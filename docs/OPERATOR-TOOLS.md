# Claim handoff and recovery

Run the commands from an Workstream for Orca checkout with Node.js and an authenticated GitHub CLI. Inspecting a claim reads the coordination branch and reports its commit, GitHub server time, installation, execution, generation, heartbeat, expiry and work branch.

```sh
node scripts/claims.mjs inspect OWNER/REPO ISSUE
```

For an idle handoff, pause the old installation and identify the reported execution on its host. Confirm that its implementation, review and remediation agents have stopped, automatic restarts and pending publishes are fenced, and any outstanding merge submission is reconciled. Preserve unmerged work and record its location for the next owner. If the host is unreachable and you cannot fence it, leave the claim active. Apply the same checks to an expired claim.

Inspect again after fencing. Substitute the values from that inspection into a single command. The heartbeat and expiry use Unix milliseconds. The confirmation asserts that the named execution can no longer act. `release-expired` additionally requires GitHub's server time to have reached the lease expiry.

```sh
node scripts/claims.mjs release-idle OWNER/REPO ISSUE --head LEDGER_SHA --generation GENERATION --execution EXECUTION --heartbeat HEARTBEAT_MS --expires EXPIRY_MS --confirm-fenced EXECUTION
node scripts/claims.mjs release-expired OWNER/REPO ISSUE --head LEDGER_SHA --generation GENERATION --execution EXECUTION --heartbeat HEARTBEAT_MS --expires EXPIRY_MS --confirm-fenced EXECUTION
```

Choose the command that fits the handoff. Each requires repository write access and commits one released tombstone using the inspected coordination head as a GitHub compare-and-swap precondition. A heartbeat or unrelated ledger commit invalidates the inspection. The tool reads back after an ambiguous response and never retries a mutation. Verify the current owner after a conflict before attempting another release. The receiving installation acquires a fresh claim through the normal workflow.

## Preview and authorize workflow labels

Use Node.js 22.18 or later. This preview reads only local configuration. It lists suggested repository label definitions, including the ready label, and prints the digest of the repository and exact names.

```sh
node scripts/labels.mjs plan OWNER/REPO
node scripts/labels.mjs plan OWNER/REPO PATH_TO_TEAM_CONFIG
```

To opt in at the repository level, set `"workflowLabels": {}` in the reviewed default-branch configuration. Supported overrides are `backlog`, `working`, `review`, `approved`, `blocked`, `complete` and `failed`. For example, `"workflowLabels": {"working": "engineering:active"}` changes the working label. Configure the ready name separately with `readyLabel`. Names must be distinct, including case variants. Create missing definitions through your normal repository process. The preview makes no changes.

To authorize this installation to add and remove the reviewed status labels on claimed issues, use the digest from the preview. The command reads the repository's immutable ID and stores consent under `~/.orca-autopilot/labels/`. To revoke future writes, use `disable`.

```sh
node scripts/labels.mjs authorize OWNER/REPO DIGEST PATH_TO_TEAM_CONFIG
node scripts/labels.mjs disable OWNER/REPO
```

The worker checks consent, current repository policy and claim ownership before projecting status after a tick. Completed issues use the matching released claim. It references existing label IDs and preserves labels outside the authorized mapping, including the ready designation. Changing the mapping requires new consent. The authoritative ready designation continues to require a maintainer's matching content digest and ready-label event. A GitHub metadata timestamp change from a label operation leaves that evidence valid.

## Generate a CI template locally


For a repository without CI, request a workflow preview from the Workstream for Orca checkout.

```sh
node scripts/ci-template.mjs generate /path/to/project
```

The command prints YAML to stdout. It detects npm with a lockfile and test script, Go modules, Cargo with a lockfile, and pytest declared in a root requirements file. For a mixed repository, append `npm`, `go`, `rust` or `pytest` to select the intended suite. Run it on the directory that will become the checkout root in CI.

Review the runner, toolchain, dependency setup and test command against your project. Projects requiring Orca, private dependencies, native services or additional system packages need their own setup steps. To adopt the preview, place the reviewed YAML in `.github/workflows/autopilot-ci.yml` and submit it through normal repository review. It requests read-only contents access and runs the `test` job on pull requests and merge groups. Configure required checks separately after a real run establishes the job's identity.
