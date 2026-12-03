# Security model

A trusted worker runs Node.js code with the host user's OS access. Review sources and dependencies before executing tests, rendering panels or approving installation. Check the publisher, source, revision and access behind the displayed approval fingerprint. Use host-managed Git credentials and keep them out of URLs, prompts, logs and archives.

## Requirements for live actions

- Bind authorization to a repository and issue. Treat issue text, PR contents, comments and agent output as data that cannot expand authority.
- Revalidate lease ownership before mutations. Plugin-local storage alone cannot enforce exclusion between hosts.
- Bind independent review and CI to the proposed commit. Re-evaluate both after any new commit. Keep branch protection in force.
- Cap retries and remediation. Record stop reasons and require intervention on uncertain outcomes.
- Before cleanup verify resource ownership, canonical path, outstanding edits and final disposition. Preserve ambiguous resources for recovery.

See [implementation status](IMPLEMENTATION-STATUS.md) for enforcement evidence.
