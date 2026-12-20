# Product requirements

Workstream for Orca coordinates development from an authorized GitHub issue through implementation, independent review, CI, remediation, merge and cleanup. Each developer runs their own Orca and AI accounts. A developer opening the sidebar should be able to answer three questions immediately.

- Who is working on which issue?
- What evidence shows how far each change has progressed?
- Which task needs review, repair or an operator decision?

### Dashboard acceptance criteria

On an individual project, **Queued** counts distinct work moving toward merge. One issue, its active branch and its PR represent one item when the links agree. The list explains its order and distinguishes a working branch, a change waiting on another PR, and a PR already admitted to GitHub’s merge queue. **Active** counts working agents across visible workstations, including multiple agents on one item. Counts expose incomplete coverage.

Open the sidebar on the project that owns the active Orca workspace. Show **All** when the workspace has no visible project. A developer can choose **All** or another project manually. Keep that choice through refreshes and activity in the same project, and resume following when the active project changes.

The **All** view has two sections. **Connected development team** shows only workstations with an agent actively working on an identified branch. Show the branch and project, then the share of the linked issue’s checklist remaining when available and a relative ETA or **ETA unavailable**. **Live task pipeline** combines managed issues with GitHub work across visible local GitHub projects. Order rows by their latest actual item update, including consecutive rows from the same project. Put undated work after dated work. Joining an issue to its PR or seeing a second checkout must not duplicate the task.

Selecting a project opens its counts, contributors, review evidence, policies and authorized actions. Its pipeline keeps **Open PRs**, **Issues** and **Merged** visible and selectable even when a category is empty. Their counts come from GitHub’s full connections. A new merge updates the open and merged totals on refresh, and older merged rows load as the user pages through them. Changing the view must preserve the running coordinator and access to its emergency stop.

Keep **All** first in the project picker and list the projects alphabetically. A developer can search by part of a name and confirm a match by pointer or keyboard. Editing the search must preserve the current view and coordinator.

Task rows should identify the repository and issue, show the observed stage, and lead to the available validation evidence and PR. A GitHub claim identifies the owner. A joined pull request can establish a merge or check outcome. A local reviewer receipt can establish an independent AI review of a specific commit. When evidence is missing, the dashboard should say what is unknown. A native agent finishing a session cannot establish that an issue was reviewed or merged.

Share workstation activity automatically in writable private and internal repositories registered in Orca. Ask once per account and repository before sharing publicly, and preserve an explicit stop. Report assigned or observed activity and its measured or estimated remaining work. The project selector and native session inventory remain available before a developer connects a GitHub repository.

The dashboard must include a team's existing GitHub issues and PRs, including branches created outside Workstream for Orca. Identify each PR author, target branch, submitted review, exact-head check evidence and observed overlaps with other open PRs. Surface incomplete reads. An ordinary GitHub issue can appear on the dashboard before a maintainer designates it for execution. Each installation retains control of its own credentials and scheduler.

Use the same whole-issue evidence for branch progress in both views and on peer workstations. Display only the percentage above the bar and describe percent remaining in its accessible label. Show 0% when the parent is confirmed complete. An issue still open after its last child closes awaits acceptance. Pause the ETA for waiting or blocked work.

| Operator need | Implemented control |
| --- | --- |
| Authorize a specific task | The worker checks issue content, maintainer designation and default-branch policy. |
| Avoid duplicate work | A renewable GitHub claim binds the issue to an execution and branch. The scheduler verifies dependencies and observes concurrent work. |
| Review a concrete change | The author and reviewer receive separate assignments. Their receipts identify the exact commit. |
| Decide whether to proceed | The dashboard shows task state, review and CI evidence. Remediation consumes a bounded budget. |
| Finish safely | Guarded queue admission requires current evidence and policy. Cleanup checks the merged PR and local ownership. |

The supervised fixture reached an operator merge after unattended authoring, independent review and three successful GitHub Actions jobs. Separate-account testing on two physical computers remains open. [Implementation status](IMPLEMENTATION-STATUS.md)
