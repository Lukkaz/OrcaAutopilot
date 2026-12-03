# Implementation status

On December 3, 2026 the private live fixture exercised a two-client claim race and an assisted issue-to-PR run. The claim ledger used an expected branch commit so only one competing write succeeded.

| Stage | Observed result |
| --- | --- |
| Implementation | An Orca coding session implemented issue 2 in a dedicated worktree. PR 3 changed only `greeting.txt`. |
| Review | A separate Orca reviewer ran. The multiline review prompt needed the operator to submit it. The run also needed reload recovery. |
| CI | Two GitHub Actions jobs named `contract` passed on head `201d6261847fd9955ed9f3bdc6c226c5b2addade`. |
| Merge | The operator merged PR 3 at 21:03:01 UTC. Guarded queue submission has local test coverage and still needs a live acceptance run. |
| Cleanup | Final worktree, terminal and lease cleanup evidence is pending. |

The fixture is private. [Issue 2](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/2) · [PR 3](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/3) · [First contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201808093/job/144595219701) · [Second contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201824726/job/144595280672)

The source also includes digest-bound issue authorization, default-branch policy reads, dependency scheduling, bounded remediation, head-bound reviewer receipts, guarded queue checks, local diagnostics and committed-source packaging. Use the [testing guide](TESTING.md) to verify the revision being installed. Live evidence above applies to that fixture run.
