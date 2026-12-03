# Product requirements

Autopilot lets a repository operator turn an authorized GitHub issue into a reviewed PR from the Orca sidebar. Team policy defines eligible work and the conditions under which the plugin may request merge queue admission.

| Operator need | Implemented control |
| --- | --- |
| Authorize a specific task | The worker checks issue content, maintainer designation and default-branch policy. |
| Avoid duplicate work | A renewable GitHub claim binds the issue to an execution and branch. The scheduler verifies dependencies and observes concurrent work. |
| Review a concrete change | The author and reviewer receive separate assignments. Their receipts identify the exact commit. |
| Decide whether to proceed | The dashboard shows task state, review and CI evidence. Remediation consumes a bounded budget. |
| Finish safely | Guarded queue admission requires current evidence and policy. Cleanup checks the merged PR and local ownership. |

The assisted fixture reached a manually merged PR with two successful Actions jobs. Operator review-prompt submission, reload recovery and outstanding live checks are recorded in [implementation status](IMPLEMENTATION-STATUS.md).
