# Orca Autopilot

Autopilot for Orca takes a maintainer-designated GitHub issue through an execution lease, an isolated coding session, a draft pull request, independent review, CI and supervised merge. It runs as a native Orca panel and trusted worker. GitHub holds shared claims and repository policy. Orca holds local execution and recovery state.

## Install

Use Orca 1.4.287 or later with Git, an authenticated GitHub CLI and an installed Codex or Claude Code account. Each teammate needs read access to the private source repository.

```sh
orca plugin install Lukkaz/OrcaAutopilot
```

Inspect the access list and run the approval command printed by Orca. On Linux outside an Orca terminal, use `orca-ide` in place of `orca`. A complete extracted release ZIP also installs with `orca plugin install .` from its root. [Team setup](docs/TEAM-SETUP.md)

Open the **Autopilot** sidebar, select a local Orca Git project, and finish setup. Open **Tasks** and use **Create issue** for a new task, enter its number under **Designate an issue ready**, review the full title and body, and confirm that exact revision. The task CLI also supports designation. Click **Start** to authorize the shared coordination branch and scheduling. Each developer uses their own credentials. Supervised runs can hand the verified PR to a human on GitHub. Autonomous admission requires a locally enabled, policy-protected merge queue. [Operator tools](docs/OPERATOR-TOOLS.md) / [Configuration](docs/CONFIGURATION.md)

Three supervised fixture tasks reached merged, closed and cleaned-up state on Windows. The third exercised a real CI failure, an agent repair and a fresh independent review. Operators merged the exact reviewed heads. The live checks and interventions are recorded in the verification log. [Implementation status](docs/IMPLEMENTATION-STATUS.md)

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
