# Contributing to Workstream for Orca

## Report a bug

Check [troubleshooting](docs/TROUBLESHOOTING.md) for the symptom and search [existing issues](https://github.com/Lukkaz/OrcaAutopilot/issues). If the bug is new and safe to discuss publicly, use the [bug report form](https://github.com/Lukkaz/OrcaAutopilot/issues/new?template=bug_report.yml).

Give the plugin version or source revision, Orca version, operating system, and shortest set of steps that shows the problem. Describe what you expected and what you saw. If an error matters, quote just the relevant redacted line. Use a disposable repository and made-up names in examples. Keep private security reports, credentials, private URLs, local paths, and raw logs out of public issues and pull requests.

For a suspected vulnerability, follow the [security reporting instructions](docs/SECURITY.md#reporting-a-security-issue).

## Develop a change

With Git, Node.js, npm and the Orca CLI available, install the dependencies and verify the plugin from the root of a trusted checkout.

```sh
npm ci
npm run verify
```

Verification validates the manifest, runs the tests, renders the panel scenarios, and generates SDK declarations for TypeScript checks. While iterating, run `npm test` for behavior changes or `npm run check` for panel changes. See [testing and packaging](docs/TESTING.md) for the tested tool versions and individual commands.

In your pull request, link the relevant issue, explain what changed, and list the checks you ran. For a live integration, record the tested revision, command or panel action, environment, and observed effect. Label fixture results clearly. Keep generated types, build output, and credentials out of the patch. See [implementation status](docs/IMPLEMENTATION-STATUS.md) for existing live and fixture coverage.

## Publish a release

Raise the stable version in `orca-plugin.json`, update the changelog, and merge the reviewed change into `main`. GitHub Actions runs verification again on the merge commit before publishing its versioned tag, ZIP and SHA-256 checksum. Orca’s community index then picks up the release for eligible catalog installations. [Release workflow](.github/workflows/release.yml) · [Install and update](docs/TEAM-SETUP.md#install-on-each-machine)
