# GitHub adapter

Construct `new GitHub(repository, gh)` from `src/github.ts`. Pass a canonical GitHub.com `owner/name` and an async `(args: string[]) => Promise<string>` runner that invokes the authenticated `gh` executable directly, returns stdout, and throws on nonzero exit. Run with the current developer's credentials. Keep command output out of agent prompts.

| Method | Result or effect |
| --- | --- |
| `inspect()` | Read-only identity, permissions, default branch, labels, protection, rules, workflows and merge options. Optional API failures are reported as unknown. |
| `readyIssues(label)` | Open issues bearing that label, ordered by issue number. |
| `initializeCoordination()` | Explicitly creates the dedicated `autopilot/coordination` branch from the default head if absent. Only call after setup authorization. |
| `readClaim(issue)` | Current claim or null. Released claims remain as tombstones. |
| `acquire(issue, owner, ttlMs, recovered?)` | Claims a free issue. Owner supplies installation, developer, execution and branch. An expired active record requires explicit recovery using the observed claim after fencing its old execution. |
| `verify(claim)`, `renew(claim, ttlMs, pr?)`, `release(claim)` | Check ownership before an external side effect, extend ownership or relinquish it. Stop the associated execution before release. |
| `findPr(head, base)`, `createPr(claim, base, title, body)` | Find a matching same-repository PR or create one after ownership verification. |
| `checks(pr)` | PR head OID, state, review decision and GitHub status-check rollup. |

The ledger stores one JSON document per issue on the coordination branch. Every write uses GitHub's `createCommitOnBranch` mutation with the exact branch OID read alongside the claim. Concurrent writes to different issues can also conflict. Re-read after a failure before deciding to retry. An ambiguous write never authorizes dispatch. Preserve the execution identity across recovery, revalidate it and reconcile any existing Orca workspace before launching. Expiry alone cannot establish that an agent has stopped. A successful ownership check and a subsequent external action are separate operations. Use execution-specific branches and head-bound merge operations.

Repository writers are trusted. Protect the coordination branch against deletion, force-push and manual rewrites. The ledger cannot fence administrators or an agent with independent write credentials.

The `reserveMergeIntent(claim, intent)` method verifies current ownership and PR binding, then atomically creates a permanent record under `merge-intents/<pr>/<head>.json`. An existing record returns false. An ambiguous write throws and prevents enqueue. Renewing or releasing the lease preserves intent records.

## Reporting task effort

When publishing a stage, the owner writes the lease heartbeat, the v1 stage at `progress/<issue>.json` and `progress/<issue>.effort.json` in the same expected-head commit. The effort file contains four numeric fields and the Git blob ID of that exact stage, or JSON `null` to clear the estimate. Assignment receipt IDs stay in the local journal. Stage JSON uses two-space indentation and a trailing newline. A compact v1 stage rewritten by an older client therefore has a different blob ID even if its fields and heartbeat second match.

A reader first pins the coordination revision. It reads the claim and both progress files at that revision and requires matching ownership generation, heartbeat, stage blob ID and role. Once a PR exists, its observed head must also match. A report older than 15 minutes supplies no current effort value. Missing reports leave ordinary claim, stage and CI observations available.

## Live verification

On December 3, 2026, two Windows Node clients invoked this adapter with separate `gh` subprocesses against issue 2 in the authorized disposable repository `Lukkaz/orcaautopilot-live-20261203`. Both read the same coordination head before either submitted its mutation.

| Operation | Observed GitHub result |
| --- | --- |
| Competing acquisition | GitHub accepted generation 1 at `a6f82ec91a6753e2782a0e8d481c9a586a84f90a`. The other mutation reported that the ref had advanced from expected head `1b6de846ce945fcee5c8b0377143c0435bbd8b39`. |
| Renewal | `5e0981e89c74c5e9fba55a2bdae55eb52ac78587` recorded heartbeat 1796331156000 and expiry 1796331159000, both in Unix milliseconds. |
| Expired recovery | Ordinary acquisition rejected the expired record. No agent had been launched for either test client. Supplying the observed expired generation explicitly acquired generation 2 at `a9312a03bf15d83bbd88eb07febb71e37c927e6f`. Verification and release with generation 1 both failed. |
| Release | Re-reading the record at `bee2260d165bd67be8c2cc21c986b28360178e7f` confirmed generation 2 was released. |
| Onboarding and discovery | The authenticated viewer was Lukkaz. The ready list contained issue 2. The branch endpoint reported main as unprotected. The rules endpoint returned HTTP 403 for the private repository's plan, and the adapter reported rules as unknown. |

Inspect the retained evidence with `gh api "repos/Lukkaz/orcaautopilot-live-20261203/commits?sha=autopilot%2Fcoordination"`. Run `orca plugin test .` for offline race, recovery and lost-response regression coverage.
