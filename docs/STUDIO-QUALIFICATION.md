# Studio claim qualification

Two developers run the production GitHub claim adapter against one disposable issue in `Lukkaz/orcaautopilot-live-20261203`. A passing race has two authenticated GitHub users on independently identified computers, one shared expected coordination head, one accepted commit, and a GitHub rejection for the other request. Both operators independently read back the same active claim. The handoff then checks that the losing operator can acquire generation two and that the old owner cannot renew or release it.

## Both operators prepare

Use PowerShell on each machine (PowerShell 7 also works on macOS and Linux), Git, GitHub CLI and Node with native TypeScript stripping. Node 26.12.1 is the recorded Windows environment. Each operator needs access to the source checkout and permission to write issues and contents in the existing fixture. The fixture must already have its `autopilot/coordination` branch. Schedule a quiet window for both hosts, synchronize their clocks and use separate, personally authenticated GitHub CLI sessions. The organizer supplies a reachable full commit containing this runner. From a fresh directory on **each** machine:

```powershell
git clone https://github.com/Lukkaz/OrcaAutopilot.git
Set-Location OrcaAutopilot
$revision = Read-Host 'Shared qualification revision (full SHA)'
git checkout --detach $revision
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD) -ne $revision) { throw 'Checkout mismatch' }
node --version
gh --version
gh api --hostname github.com user --jq '[.login,.id] | @tsv'
if ($LASTEXITCODE -ne 0) { throw 'Authenticate your own account with gh auth login --hostname github.com, then repeat the identity check' }
node --test scripts/studio-qualification.test.mjs
if ($LASTEXITCODE -ne 0) { throw 'Offline tests failed' }

function Studio { & node scripts/studio-qualification.mjs @args; if ($LASTEXITCODE -ne 0) { throw 'Qualification command failed' } }
function New-StudioState {
  $dir = Join-Path ([IO.Path]::GetTempPath()) ('studio-' + [guid]::NewGuid())
  (New-Item -ItemType Directory -Path $dir).FullName
}
$state = New-StudioState
$state
```

For an existing checkout of the agreed revision, start with the version and login checks from its root. Keep the shell open and save each printed state path. The standalone runner uses Node built-ins and checkout source files. Compare the two logins and numeric account IDs before creating the issue. Check the actual computer names with each operator and record which physical computer they used. Different hostnames support that observation, including when PIDs happen to match across hosts. Renaming a machine or running two containers does not establish physical separation.

## Organizer creates the race

Only the organizer runs this block. It prints the UUID to stderr before creating the issue, so save the run even if the response is interrupted.

```powershell
$fixture = Studio prepare | ConvertFrom-Json
$run = $fixture.run
$issue = $fixture.issue
$fixture
```

When both people are ready, the organizer sets one shared UTC barrier and sends these three values to the other operator. Complete the compare and handoff within the ten-minute lease.

```powershell
$at = [DateTimeOffset]::UtcNow.AddSeconds(90).ToUnixTimeMilliseconds()
"$run $issue $at"
```

**Second operator only** pastes the shared line.

```powershell
$run, $issue, $at = (Read-Host 'Paste RUN ISSUE AT') -split '\s+'
```

**Both operators** run this before the barrier. Each saves the emitted JSON locally and records the exact command, host, Node/gh versions, checkout revision and outcome. The actor reads its login and numeric ID from GitHub, saves its execution identity before attempting the mutation, and records the local hostname, PID and digest of the runner and its runtime source files.

```powershell
Studio acquire $run race $issue $state $at
$myReceipt = Join-Path $state "$run-$issue.json.result"
$myReceipt
```

The operator with `claim` is the winner. The operator with `rejected: true` is the loser. Transfer only the loser's `.result` file to the winner through your agreed channel. Keep original state directories on their respective machines. Avoid changing the active GitHub account while the run is in progress.

## Winner compares and releases

```powershell
$loserReceipt = Read-Host 'Local path to the other operator race result'
Studio compare $myReceipt $loserReceipt
Studio release $run race $issue $state
```

Run release after compare succeeds. The comparison checks the fixture, source revision and digest, barrier, expected head, distinct users and hostnames, both verified claims and the losing mutation's GraphQL conflict. It reads the winning GitHub commit, checks its parent and author account ID, and compares the claim file at that commit with the receipts. It also verifies the current active claim. The release command reads back the released record. Tell the loser to proceed only after seeing generation one and `state: released`. A timeout, missed barrier or mismatched receipt leaves the run inconclusive. Use recovery below before starting another run with a fresh issue.

## Loser takes over, winner checks stale operations

**Loser** uses a fresh state directory on the original computer under the same account. Pass the original losing race result to check the identity and verify generation one's release before the handoff.

```powershell
$newState = New-StudioState
$newState
Studio handoff $run race $issue $newState $myReceipt
$handoffReceipt = Join-Path $newState "$run-$issue.json.result"
$handoffReceipt
```

Send the handoff result file to the winner. **Winner** uses the original winning state and the received generation-two result.

```powershell
$receivedHandoff = Read-Host 'Local path to the handoff result'
Studio stale $run race $issue $state $receivedHandoff
```

The winner must see `staleRejected: true` and the verified generation-two owner. **Loser** waits for this confirmation and releases generation two.

```powershell
Studio release $run race $issue $newState
```

**Issue creator** waits for the release readback and closes the issue.

```powershell
Studio close $run race $issue
```

Record the issue URL, two race receipts, comparison, both releases, handoff and stale results, and `closed: true`. A two-operator race alone covers only acquisition. Keep physical-host qualification open until both operators confirm the machines and the complete sequence succeeds.

## Same-machine simulation and recovery

`node scripts/studio-qualification.mjs local` uses live GitHub storage, separate processes and private temporary state directories on one computer. It labels the comparison as a same-machine simulation. It also acquires two more disposable issues while the first is active, then checks the generation-two handoff and stale owner. It reports the run and state paths to stderr and keeps them for recovery.

After GitHub acknowledges a release commit, the runner reads the claim at the reported branch head. If that head is the mutation's exact parent and still contains the full pre-release record, the runner repeats the read after 250 ms, 750 ms and 1.5 seconds. Success requires a different head containing the exact released record. Four consecutive parent reads, unexpected claim contents, or an uncertain mutation response leave the release unconfirmed. The local run preserves that fixture for recovery and continues cleanup of the other issues. Use the printed run and state paths to reconcile it.

On interruption, first confirm that both actors and their GitHub CLI requests have finished on their respective machines. If issue creation lost its response, find the UUID printed before the request in the fixture's issues, checking the exact title `[disposable studio qualification RUN] SLOT`. Each participant can list matching fixtures using the actual run UUID.

```powershell
gh issue list -R github.com/Lukkaz/orcaautopilot-live-20261203 --state all --search "$run in:title" --json number,title,state,url
```

For each exact-title match, use its issue number and slot, including issues already closed during partial cleanup. Each operator runs the following from the source root for each of their state directories containing the corresponding owner file. A saved owner file is sufficient even when the claim or result file was never written. With a local run, inspect all four printed directories for each issue. Its slots are `race`, `second` and `third`.

```powershell
$slot = Read-Host 'Fixture slot'
$issue = Read-Host 'Exact fixture issue number'
$dir = Read-Host 'State directory for this attempt'
if (Test-Path (Join-Path $dir "$run-$issue.json")) { Studio release $run $slot $issue $dir }
```

`owned: false` means that this directory has no matching active claim. Try the other attempted directories, including the handoff directory. Once each operator finishes, the creator runs `Studio close $run $slot $issue`. Close checks fixture identity, creator and inactive state and confirms closure. If active ownership remains and the corresponding saved state is unavailable, preserve the issue and report the unresolved owner.

## Historical 0.1.2 runs

On December 3, 2026, Windows host Apex, Node v26.12.1, GitHub CLI 2.103.3 and GitHub login Lukkaz ran `node scripts/studio-qualification.mjs local` from the working checkout based on `892ba6b77724eab46d6167e6112c795b6e760ca4`. The test used one physical host and one GitHub identity. Physical cross-host execution and distinct operator credentials remain unverified.

Run `20207b74-7aaf-4661-92c9-e3e987f3c6c8` created issues 10–12. Processes 35084 and 36068 both proposed head `4465debdefe8fb1532a7e3f11169c5fca0c98e82` for issue 10. GitHub accepted the first at `d6f11fc2d71ca3fae38a4e5c1f10b3221cec01e0` and rejected the second with the actual and expected head. Issue 11 acquired the second slot at `4101225f405c76d60bd159e6a38e63e61812b438`, and issue 12 was refused. The first execution released, a fresh owner acquired generation two at `c72b34688b4cc49067bf9b62b8700c24027de3fc`, and both stale operations were rejected. Cleanup released issues 10 and 11 and closed all three issues. [Race issue](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/10) · [Final cleanup commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/74649630edaf9537fa707e0f7c7fefc6ecd9457c)

A repeat with script blob `0099391ff54c2d6fa9b5b78313afdede461ec2a3` and adapter blob `69b7f439367d47ad2fc55ca90e86014e0ad5f5d1` exited zero. Run `a0fc6644-85d2-40f2-967e-5251681c182e` used issues 13–15. Processes 30944 and 33920 presented the same expected head `74649630edaf9537fa707e0f7c7fefc6ecd9457c`. GitHub admitted process 30944 at `a15ae0106eb663b8d9a9179b44eb7f8959ca91cb`. Issue 14 filled capacity two, issue 15 was refused and the generation-one owner of issue 13 failed both stale writes after handoff. A separate GitHub query confirmed all six disposable issues closed. [Second race](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/13) · [Final cleanup commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/e517c9bce105ab7fa496b302fcae0836b7949738)
