# Roadmap

| Remaining acceptance work | Evidence needed |
| --- | --- |
| Recovery without operator intervention | Interrupt the worker at each external write and observe one owned outcome after restart. The assisted fixture required reload recovery. |
| Live guarded merge queue | An eligible repository enforces the pinned CI and reviewer policy, admits the exact head and reports the final merge. |
| Platform and provider coverage | Repeat the live supervised run on macOS and Linux and with Claude Code. The release qualification host used Windows and Codex. |
| Multi-host recovery | Exercise expiry and fencing across independent Orca hosts. The live two-client race verifies competing claim writes. |

See [implementation status](IMPLEMENTATION-STATUS.md) for the completed fixture and outstanding evidence.
