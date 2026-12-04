# Orca Autopilot

Autopilot gives a development team one Orca dashboard for GitHub issues, coding agents and pull requests. See who owns work, which PR needs review, whether checks ran on its current commit, and where two open PRs touch the same files. For designated issues, Autopilot can claim the work, launch an isolated agent, open a draft PR, dispatch an independent reviewer and follow CI through merge and cleanup.

## Install

Use Orca Desktop 1.4.287 or later. The plugin is public. To read team activity, sign in to GitHub CLI on the Orca host with an account that can read your work repository. Running assignments also requires Git, repository write access and an authenticated Codex or Claude Code installation.

```sh
orca plugin install Lukkaz/OrcaAutopilot
```

Inspect the access list and run the approval command printed by Orca. On Linux outside an Orca terminal, use `orca-ide` in place of `orca`. A complete extracted release ZIP also installs with `orca plugin install .` from its root. [Team setup](docs/TEAM-SETUP.md)

To get the latest merged changes later, run:

```sh
orca plugin update lukkaz.autopilot
```

### See the work

Open **Autopilot** and select a local GitHub project. The dashboard reads open issues, open pull requests and recent merges, including work opened by teammates outside Orca. Click a PR for the GitHub review. A shared-file warning links the other PRs touching those files. **All** combines projects you have connected. Both developers use their own GitHub identities. A workstation appears through its shared presence or an active claim.

<img src="docs/images/studio-sidebar.png" alt="Autopilot sidebar showing two developers with open PRs that touch the same files" width="300">

*The native sidebar rendered with a sample two-developer project.*

### Run two agents on separate tasks

1. Both developers install Autopilot and open the same repository in their respective copies of Orca. Select the project and choose **Finish setup**.
2. Have a maintainer review `.autopilot/config.json` with the CI checks the repository actually runs. For separate file ownership, enable `requireDisjointPaths` and put literal **Allowed paths** in each issue. Use `issueOwnership` if your team uses labels and assignees to reserve work.
3. From **Tasks**, designate the exact issue revision. **Start** authorizes the shared claim branch and scheduler. Each machine rechecks ownership before it publishes. A conflicting assignment waits for the claim to be released.
4. Review the PR at its current head. In a studio that requires the other developer to merge, use **Supervised** and complete the reviewed PR on GitHub. Autonomous queue admission requires an explicitly enabled, policy-protected GitHub merge queue. [Operator tools](docs/OPERATOR-TOOLS.md) · [Configuration](docs/CONFIGURATION.md)

In the sidebar's **Settings**, use **Inspect studio readiness** to compare the checked-in configuration with GitHub's effective rules. A new run requires configured CI jobs and the coding agents selected by policy. Workstation presence is opt-in per repository. For a two-person rollout, choose **Supervised**, designate one issue, and have the second developer review and merge the verified head on GitHub. [Team setup](docs/TEAM-SETUP.md)

The Windows fixture exercised real Codex authoring, independent review, failed CI, remediation, contested claims, coordinator restart and cleanup. On PR 22 both agents completed unattended and a human merged the reviewed head. Two native coordinators shared one GitHub login in contention testing. The two-operator guide gives the commands for acceptance under separate studio accounts. [Frozen pilot](docs/STUDIO-FROZEN.md) · [Second coordinator](docs/STUDIO-DUAL.md) · [Two-operator qualification](docs/STUDIO-QUALIFICATION.md)

For a two-developer acceptance run, use the same plugin revision on both computers. Sign in separately, connect the disposable repository, then run the [two-operator qualification](docs/STUDIO-QUALIFICATION.md). It records the competing claim results, handoff and stale-owner checks.

Click anywhere on the project dropdown to see **All** and the alphabetical list. Pick a project, or start typing its name and press Enter on the highlighted match. Choose **Search all projects…** to find words anywhere in a name, in any order. A running coordinator stays on its project while you browse. [Studio review and verification](docs/ADVERSARIAL-REVIEW.md)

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
