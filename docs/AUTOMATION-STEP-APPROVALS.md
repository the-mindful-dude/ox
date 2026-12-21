# Automation step approval operations

The automation run history exposes owner/admin decision controls only when a workflow step is persisted in the `awaiting_approval` state and no decision is already recorded.

A decision is submitted to the workspace-scoped approval API using the automation ID, run ID and immutable step ID. The UI does not optimistically mark a step approved or rejected: it reloads the run history after the API confirms the write. If the server rejects the request because the actor lacks permission, is the original requester, the approval expired, the step changed, or the pinned action/input binding is no longer eligible, the operator sees the server's conflict message and the persisted state remains authoritative.

Optional decision comments are limited to 2,000 characters and are included in the run timeline as bounded decision context. The UI does not expose step input snapshots, provider payloads, credentials or lease tokens. Approval authorization and separation-of-duties remain enforced by the application API, not by client-side role checks.
