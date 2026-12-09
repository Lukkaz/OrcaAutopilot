# Implementation status

## Default-base PR merge timing

At `845dbbb`, the default-base merge estimate uses the simple same-age repository median after verifying the current PR, gates and at least three past merges. The exact-base risk-adjusted model, sparse competing-risk model and CI/review model remain available for prospective comparison. A stacked PR still uses its matching base. All forecasts are conditional on the PR merging.

A Windows Node 26.12.1 replay of timestamped December 5 public GitHub responses ran the production reader using evidence saved at minute 20. The first panel supplied 12 verifiable checkpoints out of 19. On the six resolved pairs also covered by 0.1.35, median absolute error fell from 181.7 to 61.3 minutes and p80 from 520.2 to 126.8 minutes. Three of six were within an hour for each version.

| Historical panel | Verifiable | Estimates | Merges scored | Median absolute error | p80 | Within one hour |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dashboard responses | 12/19 | 8 | 7 | 112.6 min | 143.9 min | 3/7 |
| Separate PRs with matching head and gate observations just before the checkpoint | 11/18 | 7 | 6 | 185.9 min | 332.2 min | 2/6 |

As of December 9 at 21:20 UTC, one estimated PR from the first panel remained open and one from the second closed without merging. All the displayed points in these two panels equalled the simple median. The first panel informed the estimator change. The second panel's outcomes were examined after the change was frozen. Neither is a live issuance by the new release.

## Branch forecasts and minute-20 evaluation

On December 9, 2026, a native `orca plugin test` mount on Windows with Orca 1.4.299 and Node 26.12.1 compared the released `300d6c9` panel and `ccf5790` against the same captured local inventory. Eight working cards were visible and one was waiting. The release showed zero numeric estimates on the working cards. The updated panel showed eight current-turn estimates and kept the waiting card paused. Six working cards reported opening a PR as their next branch milestone and two showed a base PR dependency. Neither panel issued a first-PR, merge or issue-closure time in this local snapshot. Atlas had three open PRs and no active branch card.

A second paired field check at `8a51c71` from 21:13:29 to 21:14:31 UTC compared nine working cards. The release again showed zero numeric estimates. The candidate showed eight current-turn estimates of 7–40 minutes, using 4–25 surviving turns each. Six had an observed range. The ninth reported too few prior turns lasting that long. None showed a numerical branch milestone estimate. The isolated first-PR journal started empty and recorded five pending episodes, two existing PRs and one unknown outcome. This measures field coverage on the workstation. Turn completion error requires observing those turns finish.

Two consecutive-opening samples froze the production reader outputs at minute 20, using candidate revisions `fa73358` and `db9fee4` against `300d6c9`. The first group enrolled 12 PRs and the second enrolled 16. Across both groups, 19 PRs were still open at the checkpoint. The candidate issued six conditional merge estimates, the release issued two and the simple repository median issued 17. The other 13 candidate decisions comprised five unverified targets or requirements, three blockers, two rework states, two with insufficient history and one outside the horizon. Only one of the 19 had a verified issue target and neither reader issued an issue-closure forecast. At 21:13 UTC none of the six issued merge estimates had resolved. Coverage is measurable immediately. Median and p80 error require observed outcomes on the same PRs.

The broader sparse-history and CI/review forecasts remain experimental. In a retrospective sparse-history trial with 19 paired merges inside 30 days, the experimental median absolute error was 241 minutes versus 318 for the repository median. The middle 80% range had a median width of 41.6 hours, and p90 error worsened when later merges were included. This differs from the live checkpoint trial above.

Run the following commands with Node 26 and authenticated read access via `gh`. Choose an already-ended UTC opening window whose earliest opening is still under 20 minutes old. Enrollment freezes the earliest indexed openings up to the supplied limit before their checkpoint. Capture waits for minute 20 and saves immutable observations. Scoring can be repeated as PRs merge. The prior release directory must contain its source tree.

```sh
node scripts/live-eta-cohort.mjs enroll RUN START_UTC END_UTC 16
node scripts/live-eta-cohort.mjs capture RUN PREVIOUS_RELEASE_DIRECTORY
node scripts/live-eta-cohort.mjs score RUN
```

To score a local export of the plugin's `first-pr.episodes.v1` journal, run `node scripts/live-eta-cohort.mjs first-pr-score JOURNAL.json`. The report separates existing PRs, openings, pending observations, censored follow-up and unknown outcomes. It compares estimates saved at issuance and reports sample counts, median and p80 absolute error, the count within an hour, interval hits and width by repository. Both reports cover the observations retained in their input.

## Long-running dashboard sessions

At `df9a930`, `orca plugin test <fixture>` on Windows with Orca 1.4.299 and Node 26.12.1 mounted the production panel and held a workspace lookup open during a burst of 242 notifications. On 0.1.33 that burst started 242 concurrent lookups. The patched panel peaked at one, then read the newest pending workspace. Separate tests covered a manual project selection, a cleared workspace, a failed lookup and panel disposal.

A mounted test advanced the clock by 90 minutes while posting changed snapshots, inventory updates, workspace notifications and 180 half-minute wakes. After the panel became hidden, those events triggered zero renders and zero workspace lookups. On reveal, the latest project caption and emergency-stop control appeared. Only the newly focused project requested repository activity and overview data after its delayed lookup finished. Other mounted cases covered a paired checkout being renamed and disconnected, and three changes of repository identity while hidden.

Orca separately corrected the desktop suspension watchdog in [Orca PR #60328](https://github.com/stablyai/orca/pull/60328). The plugin tests exercise its own request and rendering behavior with a simulated clock.

## Project picker across Orca servers

At `bd0a9a1`, `orca plugin test <fixture>` on Windows with Orca 1.4.287 and Node 26.12.1 mounted the picker with registrations from this machine and one live paired server. Two Atlas checkouts shared a Git remote and folder basename. In 0.1.32 the local option displayed only the project name. With the fix, both choices included their respective server and folder, searching the remote caption selected its exact registration, and it stayed selected through a simulated disconnect and reconnect. Fixtures also checked named SSH targets, colliding server names, unavailable folder hints and alternate routes to one checkout.

At `0730409`, Windows with Orca 1.4.287 and Node 26.12.1 returned nine visible native registrations and four paired registrations from one live paired server. Two project names appeared on both machines. A mounted `orca plugin test <fixture>` read the real inventory and selected a local and a paired checkout sharing one Git remote. Each retained its selection through a simulated disconnect and reconnect. Only the local selection requested repository activity. A separate live Atlas fixture showed one entry for a local directory registered twice and distinct folder labels for two different directories.

Two additional mounted tests replayed routing arrangements using replies from that same paired server. The first exposed the four paired registrations through two saved routes and produced four project choices. The second exposed one of those checkouts through the native runtime inventory and the paired reader, alongside separate local and SSH registrations. It produced three choices and retained the selected registration. Tests with controlled inventories cover two servers with the same display name, replacement pairings, partial listings and reuse of a project ID. Ambiguous native registrations are inspect-only. The worker remembers native registration conflicts for its lifetime.

## Project picker folder labels

At `d0ab418`, the dropdown and project search show one option for registrations of the same folder on the same host and of the same project kind. Separate checkouts with matching project names show the shortest distinguishing folder suffix. A focused workspace keeps its exact registration for repository reads and actions. Entries without enough folder information stay individually selectable.

On Windows with Orca 1.4.287 and Node 26.12.1, `orca plugin test <fixture>` mounted the picker with a live local Git registration, an additional registration for the same directory, and a separate temporary directory. The duplicate produced one option and the separate directory added a second option with a folder label. No host registrations were changed. `npm ci` and `npm run verify` passed 609 plugin tests, 18 script tests, five panel renders and TypeScript checks.

At `958b42c`, `orca plugin test <fixture>` on Windows with Orca 1.4.287 and Node 26.12.1 mounted the production panel using the local Git registration, a simulated alias and a separate temporary checkout. The same fixture showed two UUID-labeled registrations with 0.1.30. The repaired picker showed one entry for the shared directory and folder suffixes for the two distinct checkouts. The selected alias retained its registration ID.

Additional regression cases cover different names for a junction and its target, ambiguous remote paths, unavailable mounts, overlapping generated labels, a partial paired refresh and selection beyond the 500-option limit. A paired directory fixture with 400 aliases retained all three distinct projects. A read through the default paired reader returned four registrations from one server.

## Live task pipeline with optional CI and review data

On Windows with Orca 1.4.287 and Node 26.12.1, the 0.1.29 reader at `68899ac` returned a nested `undefined` review state for open PRs that had CI data only. Orca's panel response validator rejected the entire activity result, including valid issue and merged PR rows. In a live read of the affected local project, the 0.1.30 reader passed that same validator. One observation returned two open PRs, the first 40 issues and 20 merged PRs. Both issue and merged-PR continuation requests succeeded.

Run `npm run verify` for the regression cases. They exercise CI only, review only, and neither gate, and compare the repository response, forecast records and compact overview rows with their JSON round trips.

## Author, gate and repository timing at minute 20

The model at `ed42057` predicts when a PR will close its verified linked issue. During the 20-to-40-minute checkpoint it combines two estimates of remaining time. The first uses verified issue-closing PRs that survived the target age, matching draft, review, author and issue intake timing. The second uses the wider same-repository, default-base merge history. It weights comparable merges by author, opening hour, weekday versus weekend and recency, then adds the observed median lag from merge to issue closure. The strength of this estimate depends on its effective sample size. The model combines the estimates on a logarithmic scale and adjusts for a change in repository pace when at least 17 qualifying closures are available.

A known CI or review state can adjust the time estimate when both matching and contrasting historical states are well represented. The same gate evidence still drives the progress bar. A request for changes or a failing check requires comparable repair evidence before a time can be issued. Open peers continue to limit which forecasts qualify. Each workstation compares its checkpoint forecasts and repository medians against actual local outcomes from the same estimator generation.

A preliminary variant at `6f3350f` multiplied the time estimate by an additional factor derived from all open peers. On the 209 paired historical development cases, this produced a median absolute error of 127.3 minutes versus 124.8 for the repository median. Removing that factor reduced the model's error to 112.6 minutes. Both variants were frozen before the first live outcome or issuance in the new trial. No live outcome from this trial was used for model selection.

### Historical tests

The primary comparator is the median that the production code could compute at that checkpoint from the same verified earlier completions. Each comparison below uses PRs with both estimates. The archived clock replay reconstructs the opening context and eligibility from recorded data. The live test exercises actual CI, review, branch binding and GitHub read latency. Where a historical workstation journal is available, the production selector may use the repository median after comparing prior paired errors.

| Historical sample | Paired closures | Final model median absolute error | Repository median absolute error |
| --- | ---: | ---: | ---: |
| Development, 12 existing corpus files | 209 | 112.6 min | 124.8 min |
| Holdout, same 12 corpus files | 187 | 212.9 min | 216.7 min |
| Repository-disjoint four-repository panel | 12 | 1,326.9 min | 1,859.2 min |
| Independent November workflow panel | 172 | 68.1 min | 102.2 min |

On the 187-case holdout, 55 model forecasts landed within one hour versus 47 repository medians. Mean absolute errors were 1,111.6 and 1,111.0 minutes respectively. The repository-week bootstrap 95% interval for the median improvement spanned −46.5 to +56.1 minutes. The earlier release `3e981ac` scored 149.1 minutes on the same pairs. A comparator using unrestricted repository history scored 189.1 minutes. The final model before the workstation selector, as used at cold start, scored 173.3 minutes. The four-repository panel contributed verified closures only from cli/cli and had already been used to evaluate the preliminary variant. The results vary by repository and estimator history.

The November replication registered 11 repositories represented in earlier live measurements and took up to 600 consecutive PR openings per repository through November 1. The oldest 60% of openings per repository supplied warm-up and the newest 40% supplied the holdout. The final model was frozen before the panel was sealed or scored. Of 2,702 distinct openings, 1,083 were held out and 849 were still open at their checkpoint. The historical eligibility reconstruction admitted 199, the model issued 193 forecasts, and 172 had both forecasts and a verified issue closure. Mean absolute error on the 172 was 754.5 minutes for the final model and 767.6 for the median. Within one hour the counts were 78 and 74. The previous release had a median error of 83.7 minutes. The 95% repository-week bootstrap interval for the final model's median improvement spanned −13.8 to +86.7 minutes. Of six repositories with paired cases, three improved, one tied and two worsened. The largest, snissn/gomap, had 73 pairs and median errors of 52.9 versus 48.0 minutes. On the 50 pairs with independently dated closing-link evidence the errors were 87.6 versus 102.2 minutes. The chronological tests and prospective study use distinct PRs.

### New live PRs

On December 5, 2026, the trial used Windows, Node 26.12.1, GitHub CLI 2.103.3 and Orca 1.4.287. It sampled public PRs with one linked issue in the same repository and the repository's default base. Six non-overlapping three-minute opening windows began at 20:51, 20:56, 21:01, 21:06, 21:11 and 21:16 UTC. Each window selected up to ten PRs by a fixed hash of opening time and PR identity, with five slots for repositories over 30 open PRs and five for those with 30 or fewer. The list retained drafts, pre-checkpoint closures, abstentions and late reads. A separate exact-second trial drew from the same enrollment list and counts overlapping PRs once.

Both revisions ran `node scripts/live-issue-eta.mjs capture <case-dir> owner/repo PR` in frozen checkouts. Each started an authenticated production read at PR age 20 minutes from an empty local journal. The matched comparator was the simple repository median captured during that read. The primary endpoint is the median absolute error on PRs verified open at minute 20, with publication before minute 21 and a subsequent completed closure of the same issue by that PR. An unavailable median, unfinished PR or missed capture stays out of the paired-error calculation. All selected cases remain in the coverage report. Run `node scripts/live-issue-eta.mjs score <case-dir>` for the attributable outcome of an individual forecast. Comparative reports and immutable evidence are stored under local application data in `OrcaAutopilot/eta-replay/prospective/pr-openings-20261205-comparison`.

Two separately registered live groups measure performance in workflows with prior issue history. One used the 11 fixed repositories in the November study and retained follow-up PRs that opened from 21:04 to 21:24 UTC. The other used two three-minute opening windows beginning at 21:22 and 21:27 UTC. It excluded the 11 workflow repositories and ranked candidates by a fixed hash, admitting up to 12 unique repositories per window when at least five of the 40 recent merged PRs had a verified prior linked closure and survived minute 20. These additional groups do not change the blind cohort's coverage or accuracy denominator. Enrollment and immutable per-PR files are in `prospective/workflow-B-2104` and `prospective/verified-history-ed42057`.

The blind trial screened 1,343 indexed PRs, of which 1,032 met the screening criteria. Its 60 distinct selections spanned 53 repositories. Of the 39 verified open at minute 20, five received a model and median pair. The other 34 received an on-time read and no ETA. The 11-repository follow-up had one pair among four independently enrolled PRs still open. The verified-history sample had seven pairs among 17 open PRs, from 24 selections. Across all three groups there were 88 distinct selections, 60 open at the checkpoint and 13 on-time pairs. The last two groups were deliberately enriched for repository history and have different coverage from the blind sample. The separate exact-second check confirmed two pairs within the first second in its nested 18-PR subset, on the same PRs counted in the blind cohort.

The prespecified 22:15 UTC outcome read scored four of the 13 pairs, all from the two repository-history samples. The model was closer on three. Pooled descriptively, the model and median had mean absolute errors of 31.8 and 35.7 minutes and median absolute errors of 27.5 and 21.5 minutes. The five blind forecasts and four other history-sample forecasts were still pending. By 22:30 UTC, eight of the 34 open PRs that had received no blind-sample forecast had a verified linked-issue closure. They contribute to the coverage assessment and have no numerical forecast error.

The second prespecified read at 22:45 UTC independently checked all 13 forecasts. The same four had verified closures and nine were pending. All five forecasts in the blind sample were pending. The one completed forecast from the previously studied workflows had an absolute error of 68.1 minutes versus 94.0 for the repository median. The three completed forecasts from the verified-history sample had median absolute errors of 21.9 versus 8.5 minutes. Across the four completions, the repository median led on the primary measure, median absolute error, by 6.0 minutes. The local evidence file `prospective/cadence-20m-verified-20261205224500.json` contains every issued forecast and the outcome observed at the cutoff. The seven-day follow-up updates `prospective/cadence-20m-latest.json`.

For the historical replay use `CHECKPOINT_ARCHIVED_INPUTS=1` and `CHECKPOINT_EVAL_ROWS=1` with `node scripts/evaluate-checkpoint-eta.mjs holdout <prior-src> <overlap-snapshot-or-dash> <corpus-files...>`. The frozen input manifests and paired reports for this revision are in `OrcaAutopilot/eta-replay/residual-study`, `sealed-20261205` and `sealed-liveworkflows-20261205`. After `npm ci`, `npm run verify` at `5f61b0e` passed 604 plugin tests, 18 script tests, five panel renders and TypeScript checks.

## Open PR pagination and prospective ETA measurements

At `fb456f5`, branch ETA lookup follows the open-PR connection until the scanner accounts for every PR. It fetches detailed CI, review and issue data for tracked branches outside the initial activity page. A fork with the same branch name is distinguishable by repository. Two same-repository PRs with that name, a changing page count, a repeated cursor or incomplete identity evidence withhold the branch binding. Open same-base peers contribute waiting-time evidence. The activity list keeps its existing display budget and gives tracked branches priority.

On December 5, 2026, authenticated reads on Windows with Node 26.12.1, GitHub CLI 2.103.3 and Orca 1.4.287 verified off-page tracked branches. The command `node <temp>/eta-live-full-read.mjs owner/repo head-branch` drove the production repository reader. At `163819e`, cli/cli #14259 linked to #14134 with 67 open PRs and microsoft/TypeScript #65670 linked to #65653 with 320. At `fb456f5`, microsoft/vscode #352093 linked to #352067 with 3,378 open PRs. The cold VS Code read used 34 continuation pages and took 145 seconds. Failed checks withheld its ETA.

To capture a live forecast, run `node scripts/live-issue-eta.mjs capture OUTDIR owner/repo PR` before the PR is 20 minutes old. The command writes an immutable enrollment, starts the dashboard read at age 20 minutes and records when it actually finished. Run `node scripts/live-issue-eta.mjs score OUTDIR` to check the same repository, viewer, PR and linked issue. A score requires a verified post-forecast completion by the PR. The checkpoint minute is age 20:00 up to 21:00, with 21:00 excluded. The score reports abstentions and late reads separately and compares the repository median on paired cases when available. The capture starts with an empty workstation journal. For a pending case the scorer records the minimum error already implied by the issue remaining open. Once the current time passes the midpoint between the two ETAs, it can identify the closer estimate for any subsequent verified closure. Pending cases remain outside completed-case accuracy statistics.

### Prospective trial on December 5, 2026

Ten public PRs were enrolled before the checkpoint on the frozen `fb456f5` production model. Reads started 3 to 13 milliseconds after age 20:00 and returned in time for all ten decisions (age 20:02.817 through 20:27.477). One PR merged before minute 20. Of the nine still open, three received numerical ETAs and six received no ETA. In an eight-PR subset a second reader had already collected GitHub responses. It used the same code at the actual checkpoint and produced the same three points within 57 milliseconds of age 20:00. The two reader runs share targets and count once.

| PR and linked issue | Model ETA, UTC | Paired repository median, UTC |
| --- | --- | --- |
| bibulle/xmas-leds #105, issue #99 | Dec 5 19:28:59 | Dec 5 20:00:05 |
| opsnlops/creature-server #283, issue #278 | Dec 5 19:42:46 | Dec 5 20:14:39.500 |
| caesiumy/ko-design-md #845, issue #820 | Dec 5 20:36:37 | Dec 6 01:15:39 |

A separate busy-repository trial used `bc4e69a`, which has the same production estimator as `fb456f5`. One blinded search of the 19:01 to 19:09 UTC opening window inspected the oldest results first until three met the same-repository, unique linked-issue and over-30-open-PR criteria. The three repositories had 31, 301 and 381 open PRs. All three observations finished within the checkpoint minute. The production model issued one forecast, snissn/gomap #6372 for issue #6369, at age 20:45.617. Its ETA was 19:47:17.581 UTC, versus 20:01:01.500 for the paired repository median. The other two recorded no ETA. All planned cases, including abstentions, are retained.

A follow-up enrolled yandy-r/crosshook #1201, the next open PR in the repository of the first verified closure. It closed before age 20 minutes. Across the three final-model groups, 14 PRs were enrolled, two closed before the checkpoint, four received an ETA and eight open PRs received no ETA.

The first verified final-model outcome was bibulle/xmas-leds #105, which closed issue #99 at 19:51:20 UTC. Its 19:28:59 point was 22m 21s early. The paired 20:00:05 repository median was 8m 45s late, an absolute-error advantage of 13m 36s for the median. The two real-time readers agree on both forecasts. The outcome counts once. At 20:00 UTC, all three other final-model targets remained open. The model was already at least 17m 28s early on creature-server and 12m 54s early on gomap (the latter rounded down). In both cases the observation passed the midpoint between the paired ETAs, so the simple repository median is closer for any future verified closure. The ko-design-md point was still in the future. Exact absolute errors are pending for all three.

In the earlier `163819e` trial, yandy-r/crosshook #1199 received a forecast at age 20:00.020. It predicted 19:10:40 UTC. The PR merged at 19:06:14 and closed issue #1197 at 19:06:15. The forecast was 4m 25s late. Replaying `fb456f5` against the seven original, hash-verified GitHub responses gave the identical forecast. For this CI-stage forecast the journal recorded no paired median. A separate calculation on the sealed primary history (25 eligible completions from the latest 60 merges) gave 19:15:20, 9m 05s late. Using all four extra historical pages (139 eligible completions from 460 merges) gave 19:22:41, 16m 26s late. Both baseline calculations were made after closure.

Three other `163819e` live forecasts occurred in repositories with 36 to 63 open PRs. All three arrived at PR age 20:33 to 20:36. The final model reproduced SiteOrigin/builder #3667 on the recorded inputs, changed better-effect/effect #1982 and needed additional inputs for yrashk/ycxx #2680. These older-version forecasts are tracked separately.

The immutable plans and decisions and the periodically refreshed scores are saved outside the checkout under local application data in `OrcaAutopilot/eta-replay/prospective`. The current deduplicated final-model score is in `prospective/live-results.json`, with separately labeled cohorts, observation times and paired errors. Outcome checks are scheduled locally through December 12 or until the pending cases resolve. The independent exact-checkpoint decisions for the final model are in `OrcaAutopilot/eta-replay/checkpoints-fb456f5-live`. After `npm ci`, `npm run verify` passed at `490b77e` with 601 plugin tests, 18 script tests, five panel renders and TypeScript checks.

## Repository median comparison at PR age 20 minutes

The estimator frozen at `6571851` predicts the time when the verified linked issue closes. From PR age 20 to 40 minutes it compares completed PRs which were still open at the same age. It weights earlier issue closures using the opening author's identity, the age of the issue when the PR opened, draft transitions and whether another human had submitted a review by that age. A review submission supplies timing context. GitHub's review decision still controls the approval milestone.

The estimator measures each historical wait in both wall time and the repository's weekly pattern of merge activity. It forecasts from the weighted median and the midpoint of the shortest interval containing half the weight. It shrinks that estimate toward the repository median when the effective number of peers is small. Same-base merges without linked issues can inform working hours. Only verified linked-issue closures supply completion outcomes. The tracked activity read can cache up to four additional pages of 100 merged PRs beyond the initial 60. The journal compares the new forecast with the repository median using only previously scored forecasts from this estimator. Existing milestone, rework and issue closure handling still applies.

### Chronological test

The first panel took the latest 1,000 consecutively opened PRs per repository through December 5, 2026 at 17:00 UTC from microsoft/vscode, microsoft/TypeScript, microsoft/playwright and angular/components. The October panel took 500 per repository through October 1. After freezing the model and scoring those panels, the independent replication took 1,000 per repository through June 30 from microsoft/vscode, microsoft/playwright, github/gh-aw and zed-industries/zed. The three panels included 10,000 records, or 9,118 distinct PRs, across all PR states. Outcomes were observed through the December cutoff. In each repository and panel the oldest 60% by opening time supplied development data or warm-up. The newest 40% supplied the holdout. Scoring excluded targets from the earlier VS Code study and duplicates across panels. Angular contributed zero qualifying completions under the existing same-repository PR rule.

The unrestricted comparator uses the median opening-to-issue-closure duration of every earlier verified completion in that repository whose PR survived beyond 20 minutes. It accepts even one prior observation. A second comparator uses the same 180-day and 460-merged-PR limits as the new estimator. Both see the target at exactly 20 minutes. Past outcome times must precede the checkpoint to train a model or influence forecast selection. The replay orders past merged candidates by merge time as a proxy for their historical update ordering.

| Held-out sample | PRs forecast by both | Median error, new / unrestricted median | Mean error, new / unrestricted median | Within one hour, new / unrestricted median |
| --- | ---: | ---: | ---: | ---: |
| December | 76 | 475 / 495 min | 1,201 / 1,205 min | 10 / 6 |
| October | 25 | 149 / 161 min | 1,414 / 1,431 min | 6 / 5 |
| Independent June replication | 84 | 58 / 75 min | 954 / 954 min | 43 / 33 |
| All distinct scored PRs | 185 | 150 / 195 min | 1,117 / 1,122 min | 59 / 44 |

The new estimator issued forecasts for 185 of the 195 held-out cases with a verified closure. The unrestricted median issued 194. On the 185 shared cases the bounded repository median missed by 231 minutes at the median. On the 158 cases also forecast by the previous estimator (`9d586f9`), median error fell from 161 to 123 minutes. The pooled 95% repo-week block-bootstrap interval for the median improvement over the unrestricted baseline spanned −53 to +178 minutes across 18 time blocks. Results varied by repository. For example, the June sample improved from 76 to 38 minutes on 35 VS Code PRs and worsened from 50 to 58 minutes on 40 github/gh-aw PRs.

The timing replay assumes an eligible PR with the observed issue link. Of the 185 pairs, 156 had dated closing-link evidence by the checkpoint. Their median errors were 123 minutes for the model and 161 for the unrestricted median. The dashboard at the time of that replay required a complete open-PR scan to bind a branch. At least 110 paired cases exceeded that revision's 30-open-PR limit. The paginated reader described above supersedes that limit. On the 75 remaining paired cases, median error was 123 versus 205 minutes. The archive cannot certify the complete live feed, mergeability or CI policy for these cases either. Live display coverage and prospective dashboard accuracy must be measured from actual observations.

The first frozen run excluded PRs that reopened later and could represent review status as unknown because reviews submitted later filled the eight-review page. It scored 100 cases in the initial panels (432 / 434 minutes) and 81 in the independent panel (63 / 77 minutes). The table uses the frozen predictor with corrected checkpoint inputs. It determines open/closed state from events through minute 20 and reconstructs the first eight reviews actually created by that point from complete archived histories for all 40 truncated pages. Cohort membership and point forecasts were recalculated without fitting new model parameters.

### Reproduction and integration

On Windows with Node 26.12.1, GitHub CLI 2.103.3 and Orca 1.4.287, set `CHECKPOINT_ARCHIVED_INPUTS=1` and run `node scripts/evaluate-checkpoint-eta.mjs holdout <previous-src> <previous-vscode-snapshot> <twelve-corpus-files...>`. The previous source directory contains the unmodified `pull-goal.ts`, `pr-forecast-journal.ts`, `pr-milestones.ts`, `completion-median.ts` and `activity-time.ts` from `9d586f9`. Each panel directory includes its `archived-reviews.json` sidecar. Set `CHECKPOINT_EVAL_ROWS=1` to include per-PR predictions. The snapshots, input hashes, collectors and scored results are retained outside the checkout under the local application data directory in `OrcaAutopilot/eta-replay`.

At `6571851`, `node <temp>/issue-eta-checkpoint-live-smoke.mjs` used a synthetic eligible PR aged 25 minutes and read live public microsoft/playwright history. The initial query and four production history pages returned 400 distinct older PRs with zero errors across five requests. The parser accepted 78 verified closures with draft and review evidence and 206 merge times. This read was separate from the accuracy test. After `npm ci`, `npm run verify` passed 598 plugin tests, 18 script tests, five panel renders and TypeScript checks.

## CI and review progress through issue closure

At `b6f4d72`, a verified issue-linked PR on the default base can earn progress when named required checks pass and when GitHub reports that required review has passed. The read checks the PR number, head SHA and repository identity across requests. It checks app identity for app-bound CI. A failed check or a request for changes leaves work outstanding. Waiting alone earns no credit. The last step is the linked issue's verified completed closure.

The bar uses elapsed-time shares from prior confirmed gate completions when at least three complete traces exist. Simultaneous completions share the corresponding time. With less history it counts the individually required checks, the required review and issue closure equally. Incomplete rule evidence can still describe observed activity. The ETA compares PRs of the same age with matching CI and review state, using at least three completed peers and treating open observations as lower bounds. If both states cannot be matched, a single comparable state can supply the estimate provided it accounts for known rework. The existing repository timing model and the workstation journal provide additional estimates where applicable.

### Accuracy at PR age 20 minutes

On Windows with Node 26.12.1 and Orca 1.4.287, `node scripts/replay-issue-eta.mjs <snapshot.json> <baseline-dir>/pull-goal.ts` compared the model to `74829d0`. The baseline directory contained that revision's `pull-goal.ts`, `activity-time.ts` and `completion-median.ts`. Both versions used the same historical windows and separate journals. Error is the absolute difference between the predicted completion time and actual closure of the linked issue. The denominator includes verified PRs still open at the checkpoint.

| Sample | Previous forecasts | New forecasts | Previous median error | New median error | New forecasts within 1 hour |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original repository | 18/23 | 18/23 | 63 min | 63 min | 7/18 |
| microsoft/vscode | 12/25 | 13/25 | 338 min | 221 min | 2/13 |
| OrcaAutopilot | 0/1 | 0/1 | — | — | — |

On the same 12 VS Code PRs, median error fell from 338 to 240 minutes. The one newly forecast PR missed by 19 minutes. Four forecasts directly used milestone timing, with a 54-minute median error and a 1,068-minute largest miss. The simple repository median had 133 minutes of error on the 12 shared cases. It accepts a single prior completion and omits unresolved peers. In the original sample two checkpoints had usable stage evidence and none had sufficient milestone peers. Fourteen VS Code checkpoints had usable stage evidence. The median width of the new historical range was 699 minutes on the original sample and 2,431 minutes on VS Code.

This retrospective sample selects PRs with a verified completed issue. The replay assumes the link and PR eligibility at the checkpoint, orders past candidates by merge time, and uses the available branch rules and reviewer permissions. Historical branch-policy changes, dismissal times and complete open feeds are unavailable. Historical gates require a single unrewritten commit or a review establishing the final SHA by the checkpoint. The workstation journal can score forecasts actually displayed as new issues close.

A live read using `node <temp>/issue-eta-milestone-live-smoke.mjs` and GitHub CLI 2.103.3 exercised the production primary and supplemental queries on one active linked PR. In two read-only requests the repository, viewer, SHA, commit count and review decision matched. The result attached two CI contexts, the review and force-push pages and a complete branch-rule page. The smoke test was separate from the historical accuracy sample. After npm ci, npm run verify passed 595 plugin tests, 18 script tests, five panel renders and TypeScript checks.

## Branch issue ETA and the 20-minute replay

The branch card shows the observed PR stage, issue completion ETA and the spread of prior finishes. When a verified branch opens its PR, a future history-based issue estimate can carry forward until the PR model has enough evidence. A pre-PR planning default is labeled and expires at handoff. Waiting agents and blocked work retain their own status.

The normal read examines 60 merged PRs. An eligible PR with sparse evidence can trigger one additional page of up to 100 candidates, cached for 15 minutes per repository, viewer, base and cursor. The fallback uses verified same-repository issue closures up to 180 days old and comparable PRs that were still open at the current age. It incorporates unresolved peers and blends the narrower cohort when available. Historical min/max ranges have no guaranteed probability coverage.

The workstation journal retains the most recent 256 PR observations or changed estimates across three age bands. It saves the displayed issue forecast and competing model and repository-median estimates. Once five distinct earlier PRs in a band have paired, scored outcomes, the repository median can supply the displayed estimate when it has lower median absolute error. The Activity tab reports the earliest retained eligible observation per PR between 20 and 40 minutes after opening. Pending PRs are checked by number even if they have left the recent feed.

At `31e6f30`, `node --input-type=module` invoked the production `readRepositoryActivity` with one synthetic pending forecast in memory against OrcaAutopilot on GitHub. One read-only GraphQL request looked up the exact PR, preserved its initial ETA and reconciled its verified issue closure. This checks live integration. The synthetic forecast is excluded from the accuracy results. On this checkout, `npm ci` and `npm run verify` passed 590 plugin tests, 18 script tests, panel rendering and TypeScript checks.

### Replay at exactly 20 minutes

On Windows with Orca 1.4.287 and Node 26.12.1, the estimator at `31e6f30` ran `node scripts/replay-issue-eta.mjs <activity-snapshot.json> <baseline-dir>/pull-goal.ts`. The baseline directory held the unchanged `pull-goal.ts`, `completion-median.ts` and `activity-time.ts` from the comparison revision, `b1fa777`. The original saved snapshot supplied 30 verified issue/PR pairs. A separate read-only `gh api graphql` sample of microsoft/vscode supplied 160 merged and 30 open PRs in bounded pages after the full activity query exceeded GitHub's resource limit. The OrcaAutopilot read used the production repository query.

| Sample | Still open | Previous estimates | Previous median absolute error | New estimates | New median absolute error | Finishes within new range | Median range width |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Original replay | 23 | 17 | 90 min | 18 | 63 min | 16/18 | 699 min |
| microsoft/vscode | 25 | 8 | 283 min | 12 | 338 min | 10/12 | 2,565 min |
| OrcaAutopilot | 1 | 0 | n/a | 0 | n/a | n/a | n/a |

On the same 17 PRs in the original replay, median absolute error fell from 90 to 61 minutes. Of the 18 new estimates, five were within 30 minutes of issue closure and seven were within one hour. The largest miss remained 1,736 minutes. On the eight shared VS Code cases it rose from 283 to 338 minutes. All twelve new estimates missed by more than an hour. A simple median of earlier successful PRs still open at the target age yielded 57 minutes on 22 original cases and 165 minutes on 19 VS Code cases. That benchmark accepts a single past outcome and omits unresolved peers.

The replay reconstructs open states, treats eligible linked PRs as observable and uses completion outcomes available by each checkpoint. Archived links and final-head CI history cannot reconstruct every earlier review, head change, canceled effort or missing peer. Repository-median selection uses only previously resolved comparisons. The model was developed using these retrospective results. Live journal observations provide a separate prospective check.

## Per-agent branch estimates and workstation sharing

On Windows with Orca 1.4.287 and Node 26.12.1, `orca plugin test <fixture>` passed all 47 presence wire and worker tests on the withdrawal changes based on `988e7b7` (presence source blob `4f020e0`). Two mounted workers sharing a simulated GitHub repository verified removal on the next refresh and expiry 30 minutes after an offline publisher’s last heartbeat. The GitHub adapter tests exercised same-name workstations, legacy records and a competing update. A read-only `gh api graphql` schema query confirmed that GitHub accepts additions and path deletions in the same file change.

On Windows with Orca 1.4.287 and Node 26.12.1, `npm ci` and `npm run verify` at `7517b4e` passed 576 plugin tests and 18 script tests. Mounted worker and panel tests showed distinct agents on the same branch, an unavailable ETA for an unlinked branch, and separate states for working and waiting agents. Simulated clock tests covered a burst of status events, a missed event, the two-minute change interval and the five-minute heartbeat.

An `orca plugin test <fixture>` replay of the public sharing prompt, rendered at 360 and 720 pixels, displayed **Share activity** and **Keep private** with no connected badge before consent. A separate read-only `orca plugin test <fixture>` called the production presence reader against a GitHub repository with a previously published workstation report. Three GraphQL queries returned the named workstation. Cross-version publication and concurrent writes were exercised with a simulated GitHub service.

## Branch progress layout (0.1.27)

On Windows with Orca 1.4.287 and Node 26.12.1, `orca plugin test <fixture>` mounted the release checkout at `a8d8881` with its compactTeam scenario. An offscreen replay through the installed renderer measured both the percentage and the ETA ending at x=335 in a 360-pixel window and x=720 in a 745-pixel window. The assignment and ETA started four pixels below the bar. The README image uses the 360-pixel replay.

## Paired-server project picker (0.1.25)

On Windows with Orca 1.4.287 and Node 26.12.1, `orca environment list --json` identified a paired server and `orca repo list --environment <server-id> --json` returned four project registrations. On the working tree based on `8785ceb`, `orca plugin test <probe-directory>` mounted the Autopilot worker and panel with a simulated local project and live paired-server discovery. The dropdown included the local project and the server-qualified remote project. Selecting the remote entry displayed its server without issuing a local repository activity request.

## 0.1.22 refresh feedback and owned cleanup

On Windows with Orca 1.4.287, `orca plugin test` at `94030d7` held the visible issue-page continuation open after inventory had returned. Refresh stayed unavailable through that read. A separate All-view test failed one read and delayed another, then verified that Refresh returned after the last read settled. In an offscreen replay of the captured panel trees, the installed native renderer ran its rotation animation at 360 and 740 pixels. The indicator stayed centered at the button’s original position and used the theme’s muted foreground.

The owned worktree checks from `4ff71d0` were exercised against disposable local Orca worktrees, including one with a disabled schedule. The native cleanup command and the plugin’s guarded path had different outcomes. [Cleanup verification](BRANCH-CLEANUP.md)

## 0.1.21 branch estimates

On Windows with Orca 1.4.287, an SDK mount of both **All** and the selected project at `23c6f26` used one read-only production GraphQL response and an inventory from `orca worktree ps` and `orca worktree list`. Of eight working branches, the two with estimates appeared first in both views. The first bar and its visible label both read 15%, with an ETA of 35 minutes. The second read 20%, with an ETA of 30 minutes. Both estimates were conditional on the current head merging.

A retrospective replay of 30 completed issue/PR pairs used only completions available by each forecast checkpoint. At the final successful CI check, the model produced 25 estimates with median absolute error of one minute. Five minutes after that check, nine PRs were still open. Four had estimates, with median absolute error of 46 minutes. Twenty minutes after PR creation, 17 of 23 had estimates, with median absolute error of 90 minutes. These are conditional results on one repository with reconstructed historical states. In a live session, a further commit can replace the green head.

## 0.1.20 branch evidence and navigation

On Windows with Orca 1.4.287, the mounted panel at `e89cd0e` displayed a separately labeled PR merge window for a working branch on a read-only production repository. A fresh snapshot contained ten working branches. One had a supported timing interval. A separate replay with three test sessions bound to verified closing issues exercised two issue-completion intervals and one point estimate. The repository scan made one GraphQL request. The expanded response measured 151 KB on the same project, compared with 109 KB on 0.1.19.

At `e89cd0e`, mounted regressions confirmed that a finished agent and a reused terminal on a different checkout lost their old percentage. At `b4b37c7`, an offscreen replay using the installed Orca renderer measured both pager buttons before and after 32 navigation actions at 360 and 740 pixels wide. Each button retained its position and dimensions on every page, including short pages and expanded rows.

Historical ranges describe outcomes in samples of completed work. An exploratory retrospective placed 18 of 25 issue completions inside their observed green-head ranges. The small PR-only holdout produced three ranges across nine cases, with one of the three merges inside its range. Reconstructed historical CI and review states limit that comparison.

## 0.1.19 refresh and distribution checks

On Windows with Orca 1.4.287, installing the newer 0.1.18 listing with `orca plugin install lukkaz.autopilot --catalog community` migrated an existing 0.1.17 Git install. An independent `orca plugin list --json` read returned `running`, source kind `marketplace`, commit `857c494`, and no pending permission review. A local fingerprint of the three saved sharing preferences was identical before and after migration.

Simulated GitHub traffic during a one-hour cleanup workload with a worker restart, comparing `857c494` to `542b948` on Windows with real temporary Git repositories:

| Workload | Before | After |
| --- | ---: | ---: |
| Twelve idle projects | 240 | 36 |
| Protected merged branch | 48 | 9 |
| Failed merge-list reads | 20 | 4 |
| GitHub throttling | 112 | 4 |

Engine adapter calls at 0, 30 and 60 seconds fell from 24 to 15 for pending CI and from 20 to 13 for pending review on `2f0a1b4`. Idle intake stayed at six. These counts measure controlled workloads. The plugin also rechecks identity and occupancy when an operation may change a repository.

The two-developer fixture at `27224a8` observed eight projects. Per installation, mock GitHub requests went from 135 to 119 at cold start, 120 to 19 at 30 seconds, and 122 to 19 at one minute. At integration commit `9c19739` on Windows, a read-only invocation of `readObservationIdentity` against the affected studio repository resolved the viewer, repository, default branch and coordination and presence revisions in one authenticated GraphQL request.

On Orca 1.4.287 for Windows, a private disposable repository received a workstation heartbeat on the first worker poll with fresh storage at `27c47ab`. Two isolated native plugins used one Windows host and one GitHub login. An independent read-only plugin saw the named workstation with zero assignments. The operator had not started the scheduler or selected Share. After Stop sharing and unloading both fixtures, the presence branch remained at `514c2ed`.

## Project pipeline totals

At `e031315`, the Windows Orca claim and merge tests ran two independent GitHub adapters against a simulated GitHub ledger. Simultaneous reservations for two different PRs changing the same path produced one winner. Retrying after reading the winner’s commit still held the other PR while the native queue entry was invisible. PRs changing separate paths could proceed. The tests exercised explicit supervised approval, lost acknowledgments, restart and renamed paths. The atomic reservation covers participating updated installations. GitHub remains responsible for enforcing its native queue and required checks on submissions from other clients.

On Windows with Orca 1.4.287, a mounted project dashboard at `7e18363` showed 47 merged PRs and nine open PRs. A separate read-only GitHub query returned the same totals. Paging in the mounted panel visited all 47 distinct merged PRs over ten pages and made two continuation requests beyond the first window. A mounted regression moved an open PR into Merged while the panel remained open and checked the new totals and existing row disclosure. At `639bc2c`, a timeline regression also confirmed that a newly merged PR at the exact journaled head updates its displayed stage. Recovery and cleanup retain their own status.

An independent mounted read of the same project at `cdc61b2` saw the merged total increase to 48, matching GitHub. It also saw 97 open issues and nine open PRs. The Queued tile showed **17+** and its four pages held 17 distinct work items. The issue source was partial. GitHub had zero PRs admitted to its native merge queue. The Active tile showed 11 working agents, matching the native inventory. The test opened a row in each pipeline category and verified both Orca Tasks and GitHub actions.

## Whole-issue branch progress

For ordinary pull requests with one closing issue and no sub-issues, the calendar-time model uses recent PRs in the same repository that closed their linked issues. A read-only Windows and Node 26 retrospective at `a6b6d47` tested predictions 20 minutes after each PR opened, using earlier merges as the historical window. Expanding that window from 20 to 60 candidates produced forecasts for 12 of 18 held-out pairs, up from 11. Median absolute error among the available forecasts fell from 99 to 90 minutes. The largest error was nearly 29 hours. The percentage represents modeled remaining calendar time through issue closure. Review, CI and merge delays can move the estimate substantially.

On Windows with Orca 1.4.287, the SDK-mounted compactTeam fixture based on `9abd918` showed a draft PR with a modeled 89% of its linked issue’s duration remaining and **ETA 18 min left**, a peer checklist with **ETA unavailable**, and the first of two branch pages. The 360-pixel README image uses the installed Orca renderer with fictional data. The repository activity tests use completed parent issues and include their final acceptance interval in the forecast. Production prediction error has not been measured.

On the same Windows checkout, calling `readRepositoryActivity('Lukkaz/OrcaAutopilot')` through Node and the signed-in GitHub CLI returned two open issues, twelve completed parents and zero eligible forecasts. The GraphQL response was complete. The read used the existing bounded repository request.

On Windows with Orca 1.4.287, a mounted check of both views at `f673137` combined live repository activity with recorded native worktree inventory from a studio project. Three agents lacked native issue links and resolved via the head branches of their PRs. One displayed 1% remaining and **ETA 6 min left**, one displayed its pending checks with insufficient comparable history, and one displayed its dependency on another open branch. A subsequent native inventory contained two of the three agents. Both views traversed three branch pages in both directions, with the expected disabled buttons at the ends.

## 0.1.18 project activity and issue browsing

On December 4, 2026, an authenticated read of the affected repository returned 94 open issues. The 0.1.17 project tab displayed the size of its first 40-item response. On Windows with Orca 1.4.287, an SDK-mounted project tab used live GitHub responses and traversed all 19 pages. Its 94 distinct issue numbers matched an independent `gh issue list --state open --limit 500 --json number` read. The three responses held 40, 40 and 14 issues, and the last page disabled **Next items**.

On Windows with Orca Desktop 1.4.287, installing the catalog release over a Git install with identical 0.1.17 content returned success and retained the existing approval. A separate `orca plugin list --json` read still showed the installed source as Git. The migration instructions now call for a newer catalog release and a post-install source check.

## 0.1.17 automatic updates and stability

On Windows with Orca Desktop 1.4.287, `orca plugin list --environment local --json` identified the existing 0.1.16 install on Apex as a direct Git installation. The built-in community catalog already contained the same plugin key and repository. The effective host update setting was automatic. An isolated test of the installed desktop updater with a simulated clock and installer observed one install after the community hold, no install for unchanged versions or mismatched content, and review for an update requesting new access.

The bug hunt on base `ff4e222` reproduced a peer clock 20 seconds ahead hiding active work and a turn completion being dropped while the agent-list request was outstanding. Regression tests exercise these cases, partial or capped branch lists, rolling upgrades, and a detached Git bisect in a second registered clone. The collector retained the branch while that clone was busy and allowed unrelated repositories to proceed. The checks used local Git repositories and simulated GitHub responses.

## 0.1.16 progress and branch collection

On Windows with Orca Desktop 1.4.287, the desktop renderer displayed an assignment with 38% of its work remaining and a separate native turn with a 25% estimated remaining duration. Each had its own labeled finish time. Mounted regressions cover a newer waiting report superseding a live ETA on a second workstation.

In a private disposable GitHub repository, a developer-authored PR merged after the collector's baseline. Three real CI checks passed. The production collector verified the unchanged head, removed its local and remote source branch, then ran again. The second pass deleted zero refs. Full ref snapshots preserved all unrelated branches. The pilot used one Windows machine and one GitHub account. [Cleanup verification](BRANCH-CLEANUP.md#verification)

The integrated 0.1.16 candidate based on `c5c0746` passed `npm ci` and `npm run verify` on Windows with Orca 1.4.287. The run passed 421 plugin tests, 18 script tests, five panel render checks and TypeScript. A separate read-only GitHub check produced an issue forecast for a 6-of-10 checklist with steady closures and retained the count alone for a 4-of-10 checklist with irregular closures. These observations verify when the dashboard offers an estimate. Its prediction error was not measured in this check.

## Native turn timing on Windows

At 20:30 UTC on December 4, 2026, the issue 23 worktree was based on `c5c0746`. On Orca Desktop 1.4.287 with Node 26.12.1, `orca plugin dev request local.native-turn-read-88b11396 probe.inventory --environment local --json` selected this visible local Git worktree through `project.list` and `workspace.list`, then called `agents.list` once. The six rows contained five working agents and one done agent. Every `stateStartedAt` was an integer Unix timestamp in milliseconds, 64 to 487 seconds before the read. All six `sessionId` values were distinct UUID strings and every `terminalId` was null. The temporary probe used workspace and agent read access and was unloaded after the check.

The inventory uses a session ID even when the terminal ID is null. A forecast needs three measured same-provider turns from visible local Git worktrees that lasted longer than the current elapsed time. A single live snapshot verifies the input fields. Transition, restart and isolation tests exercise the historical estimate.

## 0.1.15 desktop and team checks

On Windows with Orca Desktop 1.4.287, a process with an empty PATH resolved the installed Git and GitHub CLI, read a private repository’s current issues and PRs, and gave the sign-in step with an empty GitHub CLI profile. Two fresh isolated native workers on revision `06e4961` published and read each other’s scoped branch reports in a private disposable repository. Both scheduler consents remained empty. The pilot used one machine, one GitHub login, distinct installation IDs, and simulated working agents. A mounted panel test showed a verified 40% remaining estimate on the peer’s assignment.

The integrated candidate passed `npm ci` and `npm run verify` with 351 plugin tests, 18 script tests, five panel render checks and TypeScript. Large-roster tests cover preserving peer names and sharing the available space across branch reports.

## 0.1.14 release checks

On Windows with Orca Desktop 1.4.287, `npm ci` and `npm run verify` passed for the 0.1.14 release candidate with 332 plugin tests, 18 script tests, five render scenarios and TypeScript. Regression cases cover project selection during asynchronous requests, truncated workspace lists, returning from Tasks after a workspace switch, and tab selection when a background read adds PRs or omits an issue connection.

## Project pipeline tabs

Revision `a3db415` passed `npm run verify` on Windows with Orca Desktop 1.4.287 (326 plugin tests, 18 script tests, five render scenarios and TypeScript). On a project with zero open PRs, zero open issues and 12 recent merges, selecting each native tab showed its matching empty state or merge list. All three tabs remained visible in each 360-pixel `orca plugin shot` capture.

## Follow the active workspace

On Windows with Orca Desktop 1.4.287, revision `8fc3561` passed `npm run verify` with 324 plugin tests, 18 script tests, five panel renders and TypeScript. In a local read-only preview, `orca worktree activate` switched between two registered projects. Native 360-pixel `orca plugin shot` captures showed the corresponding picker label and repository pipeline in both directions.

## All timeline navigation in 0.1.13

On Windows with Orca Desktop 1.4.287, the release candidate passed `npm run verify` with 320 plugin tests, 18 script tests, five render scenarios and TypeScript. A 360-pixel `orca plugin shot` of the local preview showed all three buttons on one line.

From the desktop preview, **Orca Tasks** opened the selected issue. Closing Tasks returned to All with that issue still expanded. Separate desktop checks reached an open PR, a merged PR and a verified linked chat. Exact Tasks detail and structured-chat focus were qualified on this Windows version. An ambiguous or unavailable agent leaves **Open agent** disabled.

## Individual project dashboard preview

Windows with Orca Desktop 1.4.287, source `430812d`. `npm ci` and `npm run verify` passed 299 plugin tests, 18 script tests, five native render scenarios and TypeScript. This candidate is a local preview.

The selected project shows named connected workstations, active branches and fresh remaining-work estimates. The pipeline shows five recently updated items per page. Activity is a read-only feed. Operator commands use Orca’s command palette and require a matching visible project selection.

On the desktop, a focused expanded PR kept its row identity and position across 42 samples over 84 seconds, with two automatic repository reads. In an offscreen 360 × 400 native renderer test, a newly connected workstation and a changed effort estimate preserved focus and scroll anchoring. The desktop Tasks action opened the GitHub task module. Selecting a particular issue or PR inside Tasks requires user input in Orca 1.4.287; the return-path tests cover restoration of the browsed project, page and disclosure.

## Compact All in 0.1.12

All shows workstations with active branches and one timeline sorted by item update across visible local GitHub projects. Switching Git origins drops the former journal and retains read-only access to the newly verified repository. Onboarding and scheduling remain per project. Undated items sort last. Incomplete GitHub reads are marked in the panel.

The local candidate for issue 16 builds on `31259be`. On Windows with Orca Desktop 1.4.287, `npm run verify` passed 278 plugin tests, 18 script tests, five native render checks and TypeScript. The isolated read-only preview returned 65 dated source items across seven readable GitHub repositories. UI checks used the real desktop sidebar and a separately labeled fictional fixture to exercise both the reported-percentage and estimating states.

## Workstation dashboard in 0.1.11

The production panel reads the Orca workspace inventory, local assignment journal, shared ownership records and GitHub activity. Each workstation row shows its current assignments. A remaining-effort bar requires a recent estimate for the current agent assignment. Project workflow controls are available under **Workflow policies**.

On Windows with Orca Desktop 1.4.287, the approved layout was inspected in the native renderer at 360 and 740 pixels. The public screenshot uses a fictional two-developer project. Release checks and installation evidence are tracked in [issue 12](https://github.com/Lukkaz/OrcaAutopilot/issues/12).

## Studio workflow in 0.1.9

On Windows with Orca Desktop 1.4.287, the repository activity reader was exercised against an existing two-developer repository. It returned PRs by both developers from GitHub, including same-base file overlaps. The view can read a repository before enabling its scheduler. Issue assignments, workstation presence, Autopilot claims and submitted GitHub reviews have distinct meanings.

The same repository reported conflicts against its default branch on three open PRs. The reader kept those conflicts distinct from successful head checks, a skipped job and missing human reviews. The narrow and wide panel scenarios were rendered with synthetic data suitable for sharing.

The production publication adapter pushed a docs-only `story/40-…` branch from a temporary Git worktree. GitHub confirmed draft PR 41 against `main`, closing issue 40, at head `07d3387da936f70d197a2b527e838d707609866e`. The smoke test supplied the naming policy in memory. Both fixtures were closed, the claim was released, and the unmerged commit remains on its branch. [Disposable PR](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/41)

Two independent Node processes used the production GitHub adapter on one machine with one GitHub account. Both tried to reserve overlapping paths at the same coordination revision. GitHub admitted one writer and a subsequent read still rejected the conflicting scope. A disjoint reservation succeeded while the first was active. Three disposable issues were closed and all test claims were released. Two physical machines with separate accounts remain a studio acceptance step. [Final ledger commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/75d367de2075edb5753546e81851c6d4533ebff5)

## Click-to-open project dropdown in 0.1.8

The dashboard uses Orca’s native project dropdown. Opening it shows the alphabetical choices immediately. A separate command inside the menu searches the entire observed directory by partial name. On Windows with Orca 1.4.287, `npm run verify` passed 203 plugin tests, 17 script tests, three panel render checks and TypeScript. A 500-project fixture selected a project beyond the native menu limit and retained it as the displayed selection. [Desktop verification and change](https://github.com/Lukkaz/OrcaAutopilot/issues/6)

## Single project picker in 0.1.7

Orca Desktop 1.4.287 on Windows installed candidate `559f9c7` from the private Git source. The native accessibility tree showed one editable project field with a disclosure button. Opening it listed **All** first. Typing `autopilot` in the field narrowed the list to two projects. Selecting the disposable repository closed the list and opened its project dashboard.

## Assignment effort in 0.1.6

A Windows Codex author reported 8 completed and 2 remaining effort units, followed by 10 completed and 0 remaining. The native execution adapter read 20% and 0% while Orca still identified the agent as working. The separately verified completion receipt established when the assignment finished. The estimate uses the agent's current plan and can change as scope changes. [Recorded live assignment](STUDIO-EFFORT-PILOT.md)

## Studio review in 0.1.5

The review covered distributed claims, guarded actions, team reporting, task visibility and the project picker. The evidence records the scoped code findings, disposable GitHub runs, and steps requiring a second developer. [Adversarial review](ADVERSARIAL-REVIEW.md) · [Two-machine procedure](STUDIO-QUALIFICATION.md)

## Team pipeline in 0.1.4

On Windows with Orca 1.4.287, `orca plugin dev request . dashboard.overview` read the connected disposable repository and returned five issues with confirmed merges, including issue 21 at PR 22. The native sidebar showed the four pipeline counts, connected workstation reports and expandable issue rows in the default All view. The project directory was collapsed.

A disposable stage-reporting test acquired issue 26, renewed its GitHub claim with a synthetic provisioning stage and read that stage through the independent overview adapter. Releasing the claim removed the fixture from the pipeline and the issue was closed. The test exercised real GitHub storage and separate reads on one host with one account. [Fixture issue](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/26)

## All projects and agent visibility in 0.1.3

The native All view reads Orca's project and workspace directories and current agent states. A live panel request returned all eight configured projects on the Windows qualification host, including its folder project. Browsing inventory works without GitHub onboarding. Simulated runs covered 48 active Codex authors followed by 48 independent reviewers.

Two live clients raced for disposable issue 23. One acquired it. Independent executions also held issues 24 and 25 while the first claim remained active. After generation-two handoff, GitHub-backed verification rejected the original owner's renewal and release. All three issues closed and their claims were released. [Fixture issue](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/23) · [Final coordination commit](https://github.com/Lukkaz/orcaautopilot-live-20261203/commit/a46fcab65ac7997e1d9a845313face45906c05cd)

## Studio pilot on 0.1.2

On Windows with Orca 1.4.287 a frozen candidate handled issue 21 from designation through cleanup. Both Codex sessions completed unattended at head `8ddf18f1e23aea15e50d07ecd33e9cd0a7f1a895`. The operator merged that exact head after independent review and three passing Actions jobs. GitHub closed the issue. Autopilot removed both worktrees and released generation one. The recorded candidate fingerprint identifies the tested snapshot. Subsequent onboarding and readiness changes received separate package and panel verification. [Frozen run](STUDIO-FROZEN.md) · [PR 22](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/22)

The read-only readiness handler ran through the native panel bridge on the same fixture at merge commit `119612f6a4e23f5b09e78795ea3097105a3a44ce`. It found the ready label and the configured check, and correctly reported missing default-branch protection, required human approval and enforced checks. The scheduler remained stopped.

## Earlier fixture runs

On December 3, 2026 the private live fixture exercised a two-client claim race and an assisted issue-to-PR run. The claim ledger used an expected branch commit so only one competing write succeeded.

| Stage | Observed result |
| --- | --- |
| Implementation | An Orca coding session implemented issue 2 in a dedicated worktree. PR 3 changed only `greeting.txt`. |
| Review | A separate Orca reviewer ran. The multiline review prompt needed the operator to submit it. The run also needed reload recovery. |
| CI | Two GitHub Actions jobs named `contract` passed on head `201d6261847fd9955ed9f3bdc6c226c5b2addade`. |
| Merge | The operator merged PR 3 at 21:03:01 UTC. Guarded queue submission has local test coverage and still needs a live acceptance run. |
| Cleanup | The operator closed two pristine setup shells created before pane tracking was introduced. Autopilot removed both worktrees, persisted COMPLETE and released generation 3 at coordination commit d367c3687479226b357805abfb854c5e5d77c59a. |

The fixture is private. [Issue 2](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/2) · [PR 3](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/3) · [First contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201808093/job/144595219701) · [Second contract job](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47201824726/job/144595280672)

The source also includes digest-bound issue authorization, default-branch policy reads, dependency scheduling, bounded remediation, head-bound reviewer receipts, guarded queue checks, local diagnostics and committed-source packaging. Use the [testing guide](TESTING.md) to verify the revision being installed. Live evidence above applies to that fixture run.

## Second supervised run

The native task form created issue 5 without a ready label. A maintainer designated the reviewed issue digest. The implementation and review ran in separate Orca worktrees. A read during agent startup initially missed the new agent. The operator retried observation of the existing session. A subsequent startup-grace change covers this race. The reviewer received its single-line assignment and generated its receipt without manual terminal input.

Autopilot opened PR 6 as a draft at `1bb34f67c3e837302a9a5716b763a2499afb613e`. Two Actions checks passed. The configured check and independent review let Autopilot mark the PR ready. The operator used GitHub's expected-head condition to merge at 21:15:58 UTC. Autopilot removed both worktrees and released generation 1. GitHub closed issue 5. The primary fixture checkout remained. Development reloads interrupted some panel requests during the run. The plugin reconciled the observed external state. [Issue 5](https://github.com/Lukkaz/orcaautopilot-live-20261203/issues/5) / [PR 6](https://github.com/Lukkaz/orcaautopilot-live-20261203/pull/6) / [Actions](https://github.com/Lukkaz/orcaautopilot-live-20261203/actions/runs/47204443079)

## Live remediation and fresh review

Issue 8 exercised a failing Actions job on a real PR. The remediation agent added a second scoped commit to PR 9. All three Actions jobs passed on the repaired head, `4c85c545c967602bfcc220e1abbfebc03c3b4ef8`. A development reload interrupted fresh reviewer provisioning. The plugin recovered the exact clean review worktree. The operator merged the reviewed head on GitHub at 21:32:14 UTC. GitHub closed issue 8, the generation 1 claim was released at `4465debdefe8fb1532a7e3f11169c5fca0c98e82`, and only the primary checkout remained in Git. The live runs used evolving development revisions on one Windows host. [Run evidence and operator interventions](LIVE-REMEDIATION.md)

## Acceptance remaining

Two separate Orca coordinators on one Windows host shared one GitHub account during issue 16. One held the claim, the other restarted during contention and observed external completion after PR 19 merged. Both stopped without a duplicate author launch. The first author required one Enter before the pilot changed adapter revisions. Two isolated reviewers on the updated adapter subsequently completed without terminal input. Emergency stop closed the recorded working reviewer and preserved the setup shell. [Pilot](STUDIO-PILOT.md) · [Contender](STUDIO-DUAL.md) · [Agent launch and stop](STUDIO-LAUNCH.md)

The isolated conflict fixture exercised a real negative review with green CI, a repair, fresh approval, a changed base and a verified conflict. A replacement PR passed CI and received a new review. Both test PRs closed unmerged. The engine-level conflict test used a simulated claim after repository capacity refused another live owner. [Conflict evidence](STUDIO-CONFLICT.md)

Qualification with two independent developer accounts on physical hosts remains open. The two-operator guide reproduces simultaneous admission and handoff. Windows and Codex have live coverage. macOS, Linux, Claude Code and prolonged provider outages remain unqualified. The guarded autonomous queue stays mock-tested by studio choice. One installation runs one repository coordinator at a time and retains independent profiles for its other projects. [Claim qualification](STUDIO-QUALIFICATION.md) · [Presence](STUDIO-PRESENCE.md) · [Acceptance matrix](TESTING.md)

## Distribution

The Windows Orca 1.4.287 host installed a pinned commit directly from the private Git repository using its own Git credentials. The installed key was `lukkaz.autopilot`. [Release verification](RELEASE-VERIFICATION.md)
