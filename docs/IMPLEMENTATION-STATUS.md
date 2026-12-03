# Implementation status

## Verified baseline

At commit `87fa0ab119f8`, Orca 1.4.287 accepted the starter manifest, passed both counter tests and rendered the fresh and counted panel scenarios. TypeScript 5.9.3 found JSON payload and result typing errors in the starter panel, panel test and worker.

Two builds of that commit produced identical ZIP SHA-256 `11214adc966a5e2c8448a3faaaa6b1f33fb560879b577a546bc7cb152405c215`. The archive contains only the baseline's committed files. Repeat at the release commit to include subsequent changes.

## Live operations

On the development checkout Orca 1.4.287 also recognized the replacement manifest's six capabilities, sidebar and status item. The extracted baseline release ZIP passed manifest validation. The [dashboard](panel-api.md), [pipeline](pipeline-api.md) and [GitHub adapter](github-api.md) documents describe the in-development interfaces.

The baseline verification exercised no live issue claim, coding-session launch, reviewer dispatch, CI mutation, remediation, merge or cleanup. Each needs evidence at a named revision before operators rely on it. Installation, update and uninstall instructions follow the installed CLI's help. A live private-host installation was outside this verification.
