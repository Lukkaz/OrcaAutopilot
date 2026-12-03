# Studio claim qualification

Run `npm ci` in the checkout, authenticate GitHub CLI to github.com with write access to the disposable fixture, then run these commands from the repository root.

```sh
node --test scripts/studio-qualification.test.mjs
node scripts/studio-qualification.mjs local
```

The live command uses only `Lukkaz/orcaautopilot-live-20261203`. It creates three unlabeled issues identified by a fresh run UUID. Each contender runs the production TypeScript GitHub adapter in a child Node process with a private temporary working directory and a unique execution and branch. The script delays both outbound commit requests until the same time, after the adapter has chosen its expected head. It requires two different process IDs, matching expected heads, one confirmed acquisition and one rejection from GitHub for the expected head.

With the winner still active, a separate execution takes the second issue at repository capacity two. The third issue must be refused at admission. The original winner then releases its claim, a fresh execution takes generation two, and the previous execution attempts renewal and release using its saved generation-one receipt. Both operations must fail ownership verification, and the new owner must still verify. Cleanup rechecks the fixture title, matches the saved ownership fields before releasing, and checks that each issue is inactive before closing it. State directories are printed to stderr and retained for recovery after interruption. An unrelated active lease can consume capacity and cause qualification to fail.

## Two operators on separate machines

Use the same checkout revision, synchronized clocks and independently authenticated GitHub CLI installations. Each operator records machine, revision, login, command and JSON response. Only the organizer runs the following command.

```sh
node scripts/studio-qualification.mjs prepare
```

Share the returned run UUID and issue number. Agree on **one identical Unix timestamp in milliseconds** about 60 seconds in the future. For example, the organizer can print one with `node -p "Date.now()+60000"`. On each machine create an empty private directory outside the checkout and substitute its absolute path for STATE below. Replace RUN, ISSUE and AT with the shared values. Both operators must start the command before AT with time for the GitHub reads.

```sh
node scripts/studio-qualification.mjs acquire RUN race ISSUE STATE AT
```

Compare the expected head in both responses. One should report a claim, the other a rejection with GitHub's actual and expected heads. A missed deadline, different heads, unexpected error or absent receipt leaves the race unqualified. Stop both commands before cleanup. Each participant keeps their own STATE. The winner releases the claim.

```sh
node scripts/studio-qualification.mjs release RUN race ISSUE STATE
```

For a handoff, the second operator creates a fresh private directory NEWSTATE and runs the first command below. The original winner runs the second command with their original state. Once the winner reports stale rejection, the second operator runs the third command. The issue creator closes the fixture with the last command.

```sh
node scripts/studio-qualification.mjs handoff RUN race ISSUE NEWSTATE
node scripts/studio-qualification.mjs stale RUN race ISSUE STATE
node scripts/studio-qualification.mjs release RUN race ISSUE NEWSTATE
node scripts/studio-qualification.mjs close RUN race ISSUE
```

On interruption, wait for the actors to exit. Each operator uses `release` with their persisted state for every attempted acquisition. For local runs use the printed slots and directories, substituting `second` or `overflow` for `race` as appropriate. The issue creator can then use `close` for each fixture. Claims are released through the adapter's ownership check and branch compare-and-swap. The script never force-updates the branch.

## Observed local run

On December 3, 2026, Windows host Apex, Node v26.12.1, GitHub CLI 2.103.3 and GitHub login Lukkaz ran `node scripts/studio-qualification.mjs local` from the working checkout based on `892ba6b77724eab46d6167e6112c795b6e760ca4`. The test used one physical host and one GitHub identity. Physical cross-host execution and distinct operator credentials remain unverified.

Run `20207b74-7aaf-4661-92c9-e3e987f3c6c8` created issues 10–12. Processes 35084 and 36068 both proposed head `4465debdefe8fb1532a7e3f11169c5fca0c98e82` for issue 10. GitHub accepted the first at `d6f11fc2d71ca3fae38a4e5c1f10b3221cec01e0` and rejected the second with the actual and expected head. Issue 11 acquired the second slot at `4101225f405c76d60bd159e6a38e63e61812b438`, and issue 12 was refused. The first execution released, a fresh owner acquired generation two at `c72b34688b4cc49067bf9b62b8700c24027de3fc`, and both stale operations were rejected. Cleanup released issues 10 and 11 and closed all three issues. [Race issue](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/10) · [Final cleanup commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/74649630edaf9537fa707e0f7c7fefc6ecd9457c)

A repeat with script blob `0099391ff54c2d6fa9b5b78313afdede461ec2a3` and adapter blob `69b7f439367d47ad2fc55ca90e86014e0ad5f5d1` exited zero. Run `a0fc6644-85d2-40f2-967e-5251681c182e` used issues 13–15. Processes 30944 and 33920 presented the same expected head `74649630edaf9537fa707e0f7c7fefc6ecd9457c`. GitHub admitted process 30944 at `a15ae0106eb663b8d9a9179b44eb7f8959ca91cb`. Issue 14 filled capacity two, issue 15 was refused and the generation-one owner of issue 13 failed both stale writes after handoff. A separate GitHub query confirmed all six disposable issues closed. [Second race](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/13) · [Final cleanup commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/e517c9bce105ab7fa496b302fcae0836b7949738)
