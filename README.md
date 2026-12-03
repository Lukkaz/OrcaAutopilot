# Orca Autopilot

Autopilot for Orca takes a maintainer-designated GitHub issue through an execution lease, an isolated coding session, a draft pull request, independent review, CI and supervised merge. It runs as a native Orca panel and trusted worker. GitHub holds shared claims and repository policy. Orca holds local execution and recovery state.

## Install

Use Orca 1.4.287 or later with Git, an authenticated GitHub CLI and an installed Codex or Claude Code account. Each teammate needs read access to the private source repository.

```sh
orca plugin install Lukkaz/OrcaAutopilot@main
```

Inspect the access list and run the approval command printed by Orca. On Linux outside an Orca terminal, use `orca-ide` in place of `orca`. A complete extracted release ZIP also installs with `orca plugin install .` from its root. [Team setup](docs/TEAM-SETUP.md)

To get the latest merged changes later, run:

```sh
orca plugin update lukkaz.autopilot
```

Open the **Autopilot** sidebar. **All** opens on the connected development team and issue pipeline across repositories you have set up. Expand an issue to inspect its evidence or open the PR. Native Orca sessions appear below the pipeline. Use the project dropdown to focus on one project, or expand the directory for workspace counts. To automate a local GitHub checkout, select it and finish setup. Open **Tasks** and use **Create issue** for a new task, enter its number under **Designate an issue ready**, review the full title and body, and confirm that exact revision. The task CLI also supports designation. Click **Start** to authorize the shared coordination branch and scheduling. Each developer uses their own credentials. Supervised runs can hand the verified PR to a human on GitHub. Autonomous admission requires a locally enabled, policy-protected merge queue. [Operator tools](docs/OPERATOR-TOOLS.md) / [Configuration](docs/CONFIGURATION.md)

In the sidebar's **Settings**, use **Inspect studio readiness** to compare the checked-in configuration with GitHub's effective rules. A new run requires configured CI jobs and the coding agents selected by policy. Workstation presence is opt-in per repository. For a two-person rollout, choose **Supervised**, designate one issue, and have the second developer review and merge the verified head on GitHub. [Team setup](docs/TEAM-SETUP.md)

The Windows fixture exercised real Codex authoring, independent review, failed CI, remediation, contested claims, coordinator restart and cleanup. On PR 22 both agents completed unattended and a human merged the reviewed head. Two native coordinators shared one GitHub login in contention testing. The two-operator guide gives the commands for acceptance under separate studio accounts. [Frozen pilot](docs/STUDIO-FROZEN.md) · [Second coordinator](docs/STUDIO-DUAL.md) · [Two-operator qualification](docs/STUDIO-QUALIFICATION.md)

For a two-developer acceptance run, use the same plugin revision on both computers. Sign in separately, connect the disposable repository, then run the [two-operator qualification](docs/STUDIO-QUALIFICATION.md). It records the competing claim results, handoff and stale-owner checks.

The project field shows the current selection. Use its chevron to browse with **All** first, or type directly in the same field to filter by any part of a name. Click a result or press Enter for the first match. Closing the list cancels the search. A running coordinator stays on its project. The [adversarial review](docs/ADVERSARIAL-REVIEW.md) records the fixes and the boundary between the live fixture and the two-developer acceptance test.

### Reading an agent's progress

During an Autopilot assignment the agent reports how much of its planned effort it has finished and how much it expects to have left. For example, 3 completed units and 5 remaining units give an estimate of about 63% remaining. The bar can rise if the agent discovers more work. Its label names the assignment (implementation, review or remediation) and shows the age of the estimate. PR state, CI results and merge confirmation have their own evidence. Sessions started directly in Orca expose their native activity state.

## Develop

With Orca CLI, Node.js 22.18 or newer, npm and Git on PATH, run these commands in a trusted checkout.

```sh
npm ci
npm run verify
orca plugin inspect .
orca plugin dev watch .
```

Orca transpiles the TypeScript entry points on load. Open Autopilot in the right sidebar. Ctrl-C unloads the watched folder. Run `npm run build` to archive the committed tree locally.

- [Team setup](docs/TEAM-SETUP.md), [configuration](docs/CONFIGURATION.md) and [troubleshooting](docs/TROUBLESHOOTING.md)
- [Testing and packaging](docs/TESTING.md), [capabilities](docs/CAPABILITIES.md) and [security](docs/SECURITY.md)
- [Product requirements](docs/PRD.md), [architecture](docs/ARCHITECTURE.md), [decisions](docs/DECISIONS.md), [roadmap](docs/ROADMAP.md) and [changelog](CHANGELOG.md)
