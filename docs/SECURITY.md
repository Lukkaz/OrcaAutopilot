# Security model

## Reporting a security issue

For a suspected vulnerability, ask the maintainer for a private reporting channel before sending the details. If you use a public GitHub issue to make contact, include only the request for that channel. Ordinary reproducible bugs can use the [public bug report form](https://github.com/Lukkaz/OrcaAutopilot/issues/new?template=bug_report.yml).

## Host access

Workstream for Orca runs a trusted Node.js worker under the Orca host user's operating-system account. The worker can invoke local Git, GitHub CLI and Orca CLI. GitHub operations use the credentials available to those tools on that host. Orca's manifest permissions govern host API calls. They do not constrain direct filesystem access, subprocesses or the host account's network access. Approving an installation therefore trusts its source and dependencies with that account's access. [Orca plugin authoring](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-authoring.md) · [Manifest reference](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/reference/plugin-manifest.md)

## Who can authorize work

On a studio host choose **Settings → Agents → Agent Permissions → Manual**, then inspect any customized Codex or Claude arguments. Orca documents that its defaults can permit commands without approval and that custom arguments override the global setting. Restrict host credentials to the intended repository, keep deployment credentials outside agent access, and use independent human review and protected CI for production changes. Interactive permission prompts can require a developer during a run. [Orca agent permissions](https://github.com/stablyai/orca/blob/275047f51cf02398b44c5f365947d0bab1ae4d0b/docs/site/content/docs/agents/supported.mdx)

The operator selects a repository and starts a run. Team policy comes from a Git blob at a resolved default-branch commit. Issue designation requires a writer's digest comment and ready label for the selected issue content. Labels, issue text and review messages alone grant no additional permission. Administrators and writers able to modify the policy, coordination branch, repository rules or host account are trusted. Protect those resources and review changes to them.

## Where the guarantees end

| Control | Boundary |
| --- | --- |
| Claim | GitHub serializes ledger updates using an expected branch commit. Lease verification and external effects are separate operations. Expiry alone never proves an agent stopped. |
| Agent isolation | Implementation and independent review use separate worktrees, sessions and head-bound receipts. Worktrees share Git storage and run under the host account. A review prompt requesting read-only behavior is an instruction to the agent. Host-level sandboxing and credential separation depend on the installed agent and host configuration. |
| Publication | Built-in and configured sensitive paths are policy checks on changed paths. They cannot identify secrets embedded in otherwise permitted files. Git publication transfers commit history. |
| Merge | Autonomous enqueue requires local opt-in, configured guarded queue policy, current head, trusted checks, organization-controlled rules and approval from an allowed independent human. GitHub's queue owns final integration. Operator actions in GitHub remain subject to the repository's own rules. |
| Stop | Pausing suspends scheduling. Emergency stop also attempts to close recorded live agent terminals. It cannot undo prior pushes, recall a submitted merge or discover every subprocess an agent may have started. Inspect the host and GitHub before releasing an uncertain claim. |
| Cleanup | Managed cleanup verifies ownership, the merged head, workspace identity, local changes, ignored files and recorded terminals. Installing the plugin also enables prospective collection of independently created branches. The collector checks the PR, upstream, GitHub rules, expected tip and observable worktree occupancy before deletion. Offline or unshared clones may have unpublished work. [Collection boundaries](BRANCH-CLEANUP.md) |

Use a dedicated host account and GitHub identity with access limited to the intended repositories. Keep credentials out of issue bodies, completion receipts, source and logs. See [GitHub coordination](github-api.md), [team setup](TEAM-SETUP.md) and [implementation status](IMPLEMENTATION-STATUS.md).

## Branch publication

Before pushing implementation commits, Workstream for Orca establishes its unique remote ref at the verified base, checks that GitHub reports that exact branch as unprotected, revalidates the claim, and performs a normal fast-forward push. It rejects default branches and unexpected ref changes. GitHub still enforces policy at write time; use accounts without bypass privileges. Push events on the coordination and implementation branches may trigger existing repository workflows. Scope deployment and release workflows and protect production environments before enabling automation. [GitHub protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
