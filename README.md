# Orca Autopilot

Autopilot coordinates authorized GitHub issues from the Orca sidebar. It claims work in GitHub, launches isolated coding and review sessions, tracks CI and supports guarded merge queue admission. The private live fixture produced a reviewed PR with two passing Actions jobs. An operator submitted the multiline review prompt, recovered the run after reload and merged the PR. [Implementation status](docs/IMPLEMENTATION-STATUS.md)

The private source repository is [Lukkaz/OrcaAutopilot](https://github.com/Lukkaz/OrcaAutopilot).

## Develop

With Orca CLI, Node.js, npm and Git on PATH, run these commands in a trusted checkout.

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
