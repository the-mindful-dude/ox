# ADR 0006: Durable approval for chat tool actions

- Status: Accepted
- Date: 2026-12-31

## Context

The versioned action catalogue marks internal workspace writes such as research brief and content draft creation as requiring an independent reviewer. Automation already has persisted, input-bound approval decisions. Direct chat previously enforced workspace role and autonomy but did not enforce the same action approval metadata.

A denial-only gate closed the bypass but also left chat unable to request approval. The runtime needs a durable pause and continuation path that does not create a second workflow identity or replay completed effects.

## Decision

- Chat exposes an approval-bound tool schema only when the current workspace role is otherwise authorized and autonomy is prepare. The model can propose the action; it cannot execute it.
- The server persists one approval request per workspace/run/tool-call. Its immutable binding includes the action ID/version, exact canonical input hash, input snapshot and requester.
- Requests expire after 24 hours by default, with a 30-day maximum. PostgreSQL prevents mutation of the binding and prevents a second decision after the first terminal transition.
- Only a different workspace owner, admin or member explicitly assigned the reviewer role can approve or reject. The requester cannot approve their own request. The reviewer role is workspace-scoped and is granted through the existing owner-controlled membership workflow.
- A request moves the agent run to waiting_for_approval, clears its execution lease and leaves the original workflow identity intact. The durable workflow waits using Workflow SDK sleep and resumes the same run after a reviewer decision or expiry recovery.
- On resume, the gateway rechecks current workspace membership, role, autonomy, action version and exact input hash. Only a matching persisted approved decision can grant the internal execution path. Rejected, expired or mismatched requests become non-executing tool results.
- The in-chat review card displays the exact action input and provides approve/reject controls only to an eligible independent reviewer (owner, admin or designated reviewer). The authenticated approval API repeats all policy checks; the UI is not an authorization boundary.
- Approval decisions and run transitions are recorded in run events and workspace activity history. Approval expiry is reconciled by the agent-dispatch cron.
- Automation continues to use its existing persisted step-approval lifecycle. External publishing and other reserved actions remain unavailable until their own invocation contracts are implemented.

## Consequences

Chat can now request, pause for, and resume approval-bound internal actions without weakening the action policy. Approval is bound to the exact proposed operation and cannot be transferred to changed inputs or action versions. Workflow identity remains immutable across the approval wait, avoiding duplicate dispatch and preserving provider reconciliation. PostgreSQL concurrency and tenant-isolation tests plus browser-level approval interaction tests remain required.
