# Native agent launch and emergency stop

On December 3, 2026, two Codex reviewers launched from the production execution adapter completed unattended on Windows with Orca 1.4.287. A separate emergency-stop trial closed one working reviewer and preserved the other pane. The trials used the working tree based on revision `892ba6b77724eab46d6167e6112c795b6e760ca4`, isolated temporary plugins and disposable local worktrees for [fixture PR 9](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/9). The shared plugin installation and the remote repository were unchanged.

## First-turn delivery

A prior `orca.host.call('agent.launch')` trial left the short assignment pointer in a Codex draft. The operator inspected the exact draft and pressed Enter once. That reviewer completed, but it required intervention.

The replacement path ran the following command once per assignment. The adapter checked the returned project and path, terminal handle, pane key, operation ID, and prompt handoff. The pointer names a file in the assigned worktree’s private Git directory. Independent evidence of execution came from each reviewer’s assignment-specific JSON receipt.

```text
orca agent launch --environment local --worktree <identity> --agent codex --surface terminal --prompt <assignment pointer> --json
```

Both production adapter launches targeted head `4c85c545c967602bfcc220e1abbfebc03c3b4ef8` against base `3d0382a048bd1b4d68086d86dc1b9d10c9a3b017`. Neither launch received follow-up input. The adapter polled each assigned terminal, validated the role, assignment, full head and clean worktree, and returned `done`.

| Reviewer assignment | Native launch operation | Observed result |
| --- | --- | --- |
| `a6a88183-524d-4442-bfcd-1217a0caceec` | `1796334986627-bf3d7a0aa97f4c2fb3a7f0a95c80547d` | Approved, zero findings, two local tests passed |
| `ed45fed7-0890-48ac-86d2-e36d0fce5b98` | `1796334999972-ab739b89e8104882b9a07fa77f6608a3` | Approved, zero findings, two local tests passed |

Both reviewers independently verified the fixture’s request and receipt bytes and reported three passing GitHub checks at the assigned head. A preliminary direct CLI trial also completed unattended. The harness was unloaded and all three clean worktrees and their local branches were removed.

## Emergency stop

A separate isolated harness started reviewer assignment `7640a267-4a6d-4355-bed1-edeb5caa26df` at the same head. It invoked the production `engineFor(...).stop()` through `orca plugin dev request local.stop-probe-6538b5b3 probe.stop --json`. Only the harness’s pipeline storage was simulated, using an in-memory run. The engine, native launch, host inventories and close operation used the real Orca installation.

| Observation | Result |
| --- | --- |
| Before stop | Host reported Codex session `01a23deb-d07f-7103-8f74-cc94036a7723` working on terminal `term_bc51dbe7-9d3b-4733-913f-01a94c73db78`. |
| Negative check | A copy of the launch journal with a different pane key was rejected. The genuine agent still appeared as working when the engine stopped it. |
| Stop | The engine paused the run and closed the recorded terminal after matching workspace and pane key `ec914ef0-1de7-4e75-a5f8-22a1fdce9ebc:ba18a22e-cc4d-40f3-b8e2-2d9a057be6ad`. |
| After stop | The host listed zero agents in the review worktree. Complete native terminal inventories showed two handles before and one after. The surviving setup shell `term_260090e3-5f0b-4e5a-8532-a8db64353389` retained its incarnation and output timestamp. The fixture primary checkout’s terminal inventory was unchanged. |

Cleanup checked the exact branch and head, tracked, untracked and ignored files, and the surviving shell’s identity before removing the disposable worktree and branch. The temporary stop harness was unloaded.

## Startup races and failure handling

- Immediately after a successful launch, the first host agent inventory was empty. The stop trial waited for the host to report a working reviewer before exercising the close. A regression test covers stopping earlier by selecting the current journaled native handle when agent registration is delayed. Stop rechecks the pane in the assigned workspace before closing it and records closure after a fresh native inventory confirms its absence.
- Receipt parsing tests reject a different workspace or project, a chat outcome, an invalid terminal handle, a draft, and a missing operation ID. Uncertain delivery requires inspecting the existing session. The adapter does not automatically send a second prompt.
- Both author and reviewer polling allow 90 seconds for startup. An idle session without a completion receipt after that window blocks with its terminal and workspace in the recovery message. Retry polls the same assignment. Tests cover an author still reported as working after 90 seconds, an idle author, and a reviewer that completes after operator inspection. Working agents continue to be polled up to the configured assignment deadline.
- A recorded legacy terminal still uses the original host close method. The live stop trial covered a native Codex reviewer on Windows. Other providers, remote hosts, and a host restart during stop were outside these trials.
