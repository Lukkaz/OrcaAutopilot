# Supervised reliability review

Tested the working changes over `892ba6b77724eab46d6167e6112c795b6e760ca4` on Windows with Node 26.12.1 and Orca 1.4.287. On December 3, 2026, `node scripts/orca.mjs test .` passed 138 tests across 24 files. The suite used simulated GitHub responses and disposable local Git worktrees.

| Decision | Local evidence |
| --- | --- |
| Claim and restart | Two clients with distinct developer and installation identities compete for one ledger head. One acquires the claim. Renewal now refuses to replace its recorded PR, including when the caller holds an older snapshot. Renewal from a heartbeat and adoption of an interrupted publication recheck the pinned repository and viewer before writing. |
| Publication and PR | The PR creation path now compares the remote branch tip with the author's receipt before requesting a draft. Restart tests cover adoption of the same open PR and head, changed branches, and closed or missing PRs. |
| Checks and approval | Readiness now checks the PR number on its CI response. Supervised approval revalidates the pinned GitHub identity, the claim's PR, the remote open and ready state, and agreement between the displayed, independently reviewed and remote head. A focused test changes each target separately. Guarded queue adapter tests exercise independent human review and check provenance. |
| Cleanup | The cleanup claim check also compares the recorded developer. Local worktree fixtures exercise removal confirmation and preservation of unrelated panes and later waiting turns. |

## Remaining verification

An end-to-end run with two authenticated accounts on separate hosts and an eligible protected repository remains outstanding. GitHub's draft-to-ready operation accepts no expected head. The adapter checks the head after delivery, so it can detect drift after visibility has changed. The branch-tip read and PR creation also occur in separate requests. A concurrent branch change can leave a draft requiring inspection.

The presence module and dashboard now share the Station type. The integrated checkout passed TypeScript verification on Windows.
