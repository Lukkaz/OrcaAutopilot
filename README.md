# Orca Autopilot

Autopilot is an Orca sidebar plugin for coordinating authorized GitHub issues. The product goal is a leased claim, isolated coding session, independent review, CI and policy-controlled merge. Check [implementation status](docs/IMPLEMENTATION-STATUS.md) for verified behavior.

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
