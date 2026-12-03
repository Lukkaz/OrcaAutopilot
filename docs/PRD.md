# Product requirements

A maintainer should be able to authorize work on a ready issue and see who owns it, the associated worktree, proposed changes and any intervention needed.

| Stage | Intended acceptance condition |
| --- | --- |
| Intake | Repository policy and an explicit ready signal authorize the issue. |
| Claim | One active owner holds a renewable lease. A competing or stale owner cannot advance work. |
| Implement | An isolated worktree and coding session are associated with the issue. |
| Review | An independent reviewer evaluates the current proposed commit. |
| Verify | Required CI results apply to that commit. Repairs consume a bounded budget. |
| Finish | Merge follows policy. Cleanup touches only verified run-owned resources. |

Pause for an operator when authorization, ownership, review or CI evidence is missing. See [implementation status](IMPLEMENTATION-STATUS.md).
