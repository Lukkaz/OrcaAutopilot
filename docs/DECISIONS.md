# Decisions

| Decision | Reason |
| --- | --- |
| Ship Orca-loadable TypeScript at the ZIP root | The host transpiles the manifest entry points. |
| Archive a resolved commit | Version, sources and artifact identity refer to one immutable tree. |
| Generate TypeScript declarations with the target CLI | Type checking should reflect the host being tested. |
| Record separate mock and live evidence | Mock success cannot establish credentials, remote permissions or cross-host lease behavior. |
| Require independent review and current CI before policy merge | Coding sessions cannot approve their own changes, and the proposed commit can change. |
