# Agent runtime operations

## Request lifecycle

A message submission creates a workspace-scoped run, user message, initial event and outbox record in one database transaction. The API then starts the Workflow SDK workflow and stores its workflow run ID on the OX run row. The API returns `202 Accepted`; the browser polls the OX run status endpoint rather than holding the request open for model inference.

- `GET /api/agent/runs`: active runs for the authenticated workspace, used to restore in-flight work after reload.
- `GET /api/agent/runs/:runId`: workspace-scoped run state and ordered audit events.
- `POST /api/agent/runs/:runId/cancel`: requests cancellation for a running run or terminally cancels a queued run.
- `POST /api/agent/conversations/:conversationId/messages`: idempotently persists the message and queues the workflow.

OX remains authoritative for conversations, messages, workspace ownership, run state, idempotency, event history and model selection. The Workflow SDK provides durable orchestration and a checkpoint around the execution step.

## Initial tool surface

The server supplies three function tools to compatible chat-completion models:

- `research_search_saved_evidence`: read-only search over research items and sources belonging to the current workspace. It does not browse the public web.
- `research_create_brief`: creates a draft research brief and optionally attaches up to ten existing evidence item IDs from the same workspace.
- `content_create_draft`: creates a supported-platform content draft with status `needs_review`, an initial immutable revision, optional saved-evidence references and an activity event.

The executor checks the workspace role and tool allowlist independently of the model. Owners, admins and editors may create briefs/drafts; reviewer/member roles are read-only. Arguments are JSON-parsed, strict-key checked and bounded. No client- or model-supplied workspace ID is accepted. Evidence IDs are revalidated against the current workspace inside the write transaction.

Workspace writes are atomic with their audit event. Each write takes the run-scoped PostgreSQL advisory lock and records a `tool.effect_committed` event containing the model tool-call ID and bounded result envelope. A repeated tool-call ID in the same run replays the stored result instead of creating a second brief or draft. This protects retries that replay the same tool-call ID. It is not a complete exactly-once guarantee if a workflow restarts before the model response is durably checkpointed and the provider generates a new tool-call ID on re-inference. Per-model-round and per-tool durable checkpoints are still required to close that gap. It also does not make model inference idempotent or prevent duplicate provider charges.

Tool calls are limited to five calls and three model/tool rounds per run. Result text is capped. Tool audit events record tool name, outcome and bounded entity/evidence identifiers rather than arbitrary model arguments or retained source text.

## Untrusted research material

Saved source titles, URLs, excerpts and metadata are untrusted. They are returned only as tool-role content inside an explicit untrusted-data envelope. The system prompt instructs the model not to follow instructions embedded in retrieved source material and to treat the result as evidence rather than proof.

This is a defense-in-depth boundary, not a guarantee that prompt injection is impossible. Human review remains necessary.

## Cancellation and retry policy

Cancellation is persisted in OX. A queued run can be cancelled immediately. A running model request is not forcibly terminated at the upstream gateway; its result is discarded when the workflow observes the cancellation request. Cancellation therefore may take until the in-flight model request returns or times out.

Model calls are not automatically retried in this phase because repeating a request may incur duplicate cost and tool calls may be repeated. The workflow records a terminal failure for unexpected execution errors. Follow-up work includes per-tool durable checkpoints, outbox reconciliation, lease expiry recovery and a carefully bounded retry policy.

## Required migration and deployment configuration

Apply migrations 0006–0013 before using research and durable agent execution. No migration is applied automatically by the application request path.

The Workflow SDK must be enabled in the deployed Vercel project. Live workflow execution, gateway tool-call compatibility and cancellation timing still require verification in a deployed environment. The current branch's production deployment has been blocked by the Vercel deployment quota, so CI compilation is not evidence of live runtime operation.

## Adding tools

Every new tool must have:
1. A server-authored function schema with strict bounds.
2. An explicit allowlist entry and independently enforced workspace permission.
3. A clear read/write/external-side-effect classification.
4. Idempotency and audit-event behavior appropriate to its side effects.
5. Tests for invalid arguments, denied roles, cross-workspace access and failure handling.
6. Human approval before publishing, credential changes or other irreversible external actions.

Never expose arbitrary SQL, filesystem access, arbitrary URL fetching, raw credentials or unrestricted account-management operations to tenant-facing conversations.
