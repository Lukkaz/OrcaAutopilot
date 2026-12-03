# Roadmap

| Remaining acceptance work | Evidence needed |
| --- | --- |
| Unattended review startup | A multiline assignment reaches a separate reviewer and produces a receipt without operator submission. |
| Recovery without operator intervention | Interrupt the worker at each external write and observe one owned outcome after restart. The assisted fixture required reload recovery. |
| Live guarded merge queue | An eligible repository enforces the pinned CI and reviewer policy, admits the exact head and reports the final merge. |
| End-of-run cleanup | Record released lease and disposition of every owned worktree and terminal. Preserve unrelated and dirty workspaces. |
| Multi-host recovery | Exercise expiry and fencing across independent Orca hosts. The live two-client race verifies competing claim writes. |

See [implementation status](IMPLEMENTATION-STATUS.md) for the completed fixture and outstanding evidence.
