# Product requirements

Autopilot coordinates development from an authorized GitHub issue through implementation, independent review, CI, remediation, merge and cleanup. Each developer runs their own Orca and AI accounts. A developer opening the sidebar should be able to answer three questions immediately.

- Who is working on which issue?
- What evidence shows how far each change has progressed?
- Which task needs review, repair or an operator decision?

### Dashboard acceptance criteria

The default **All** view must show queued, active, review and merged task counts, the connected development team and the live task pipeline before the project directory. Changing the view must preserve the running coordinator. Selecting an individual project gives the operator access to setup and authorized actions.

Keep **All** first in the project picker and list the projects alphabetically. A developer can search by part of a name and confirm a match by pointer or keyboard. Editing the search must preserve the current view and coordinator.

Task rows should identify the repository and issue, show the observed stage, and lead to the available validation evidence and PR. A GitHub claim identifies the owner. A joined pull request can establish a merge or check outcome. A local reviewer receipt can establish an independent AI review of a specific commit. When evidence is missing, the dashboard should say what is unknown. A native agent finishing a session cannot establish that an issue was reviewed or merged.

Workstation presence is opt-in for each repository. Report assigned or observed activity without a configurable slot ceiling, worker quota, or invented progress percentage. The project selector and native session inventory remain available before a developer connects a GitHub repository.

| Operator need | Implemented control |
| --- | --- |
| Authorize a specific task | The worker checks issue content, maintainer designation and default-branch policy. |
| Avoid duplicate work | A renewable GitHub claim binds the issue to an execution and branch. The scheduler verifies dependencies and observes concurrent work. |
| Review a concrete change | The author and reviewer receive separate assignments. Their receipts identify the exact commit. |
| Decide whether to proceed | The dashboard shows task state, review and CI evidence. Remediation consumes a bounded budget. |
| Finish safely | Guarded queue admission requires current evidence and policy. Cleanup checks the merged PR and local ownership. |

The supervised fixture reached an operator merge after unattended authoring, independent review and three successful GitHub Actions jobs. Separate-account testing on two physical computers remains open. [Implementation status](IMPLEMENTATION-STATUS.md)
