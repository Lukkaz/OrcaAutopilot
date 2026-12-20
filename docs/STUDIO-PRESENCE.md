# Workstation presence

The **Connected development team** shows workstations with a named report in this repository from the past 30 minutes. Your own workstation appears after sharing is enabled and its first report arrives. You can still see your local agents while sharing is off.

Workstream for Orca enables sharing by default on writable private and internal GitHub repositories registered locally in Orca. For public repositories it asks once for each repository and account. Choose **Keep private** to decline and **Share workstation** to change that decision later. The workstation report includes the name, branch names and agent types. GitHub attributes the commits to the publishing account. A developer with read access can observe peers before scheduler onboarding.

The worker batches changed agent activity every two minutes and sends a heartbeat every five minutes. Each agent has a separate row, including agents that share a branch. Older publishers can supply a combined branch report.

**Stop sharing** disables publication locally and removes this installation’s heartbeat, name, and agent reports from the current `autopilot/presence` branch. Teammates lose the badge on their next successful refresh. If removal fails, the last heartbeat expires after 30 minutes. Previous reports remain in Git history.

## Live verification on December 3, 2026

Two disposable Orca plugins on one Windows workstation used the same authenticated GitHub login, `Lukkaz`, and separate local plugin storage. Both used the frozen production worker and presence adapter. The repository was the private disposable fixture `Lukkaz/orcaautopilot-live-20261203`, GitHub node `R_kgDOWF-0Zw`. Both profiles were idle. A had two configured slots. B had four slots and one synthetic working assignment seeded in its isolated plugin storage. The slot values traversed the live worker, GitHub and reader path. No agent was launched for the assignment.

| Step | Native RPC and independent observation |
| --- | --- |
| Passive A | With sharing off, a poll returned no rows. The GitHub presence ref was absent before and after. |
| A opted in | The production worker generated installation `52494590-16a4-45d6-b9a7-c2e4c465167d` and published 0 of 2 slots assigned at 21:56:14 UTC. [First commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/5728ffee7a7fede11f0dc54ac47eb3294e5e37ba) |
| Passive B | With its own sharing off, B read A's exact UUID, timestamp and counts. The first commit remained the branch head. |
| B opted in | Installation `feeb4a1c-b054-4130-b05c-de5502402e4a` published 1 of 4 slots assigned at 21:56:26 UTC. A's row remained identical. [Second commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/09cb768032c5bf322eadaa9d0b0e8d2dbf4493e4) |
| Both opted out | After each explicit opt-out and poll, the dashboard reported sharing disabled and both original rows. The branch head remained the second commit. Each commit changed only `.orca-autopilot-presence-v1.json`. |

**Verification environment.** Orca 1.4.287, Node CLI 26.12.1, base revision `892ba6b77724eab46d6167e6112c795b6e760ca4`, working-source Git blobs `e9c7b5d1e1d8fa23ca61f29722aac19ffc68f6a5` (worker) and `7d6c266236b97d6cc2a418f4c4bc20123a3702f9` (presence). The two frozen harnesses had content hashes `98eaf5e33e194a788b9b21e21a4ae0137e7076bb5446b8fd3cee08e7797dd457` and `f0201702dec3fdd485bf3698358e3943569a0d56ae1d5d1a0d13b085c5d1beaa`. Each used a trusted worker with only the declared Orca capabilities `storage:own` and `workspace:read`.

**Commands and scope.** Each harness was inspected with `orca plugin inspect <dir> --json` and loaded with `orca plugin dev load <dir> --approve <verified fingerprint>`. A driver invoked `orca plugin dev request <dir> dashboard.action --data <setPresence input>`, `fixture.poll` and `dashboard.get`. The fixture method awaited discovery and invoked the production poll. The driver checked the branch independently with `gh api repos/Lukkaz/orcaautopilot-live-20261203/git/matching-refs/heads/autopilot/presence`. Both calls to `orca plugin dev unload <dir>` succeeded, and the two keys were absent from `orca plugin list --json`. The checkout development install was untouched. The live run verified immediate opt-out retention. The thirty-minute display transition was checked by the panel test with an aged timestamp.
