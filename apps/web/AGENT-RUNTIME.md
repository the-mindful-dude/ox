# Agent runtime operations

## Request lifecycle

A message submission creates a workspace-scoped run, user message, initial event and outbox record in one database transaction. The API then starts the Workflow SDK workflow and stores its workflow run ID on the OX run row. The API returns `202 Accepted`; the browser polls the OX run status endpoint rather than holding the request open for model inference.

- `GET /api/agent/runs`: active runs for the authenticated workspace, used to restore in-flight work after reload.
- `GET /api/agent/runs/:runId`: workspace-scoped run state and ordered audit events.
- `POST /api/agent/runs/:runId/cancel`: requests cancellation for a running run or terminally cancels a queued run.

- `POST /api/agent/runs/:runId/recover`: owner/admin-only, idempotent recovery for a run failed specifically by exhausted Workflow dispatch attempts. It reopens the existing outbox record and relies on the same deterministic Workflow hook token; it is not a model-execution retry.

Operator dispatch recovery is limited to 27 days after run creation inside the Workflow SDK's 30-day hook retention. The service revalidates the failed reason, missing Workflow ID, absence of cancellation/lease, completed and unclaimed outbox state, and exhausted dispatch attempt count under database locks. Each recovery carries a caller-supplied idempotency key and writes both a run timeline event and actor-attributed activity audit event. Only owners/admins can invoke it. Other failed runs and any run with a linked Workflow ID remain ineligible.
- `POST /api/agent/conversations/:conversationId/messages`: idempotently persists the message and queues the workflow.

OX remains authoritative for conversations, messages, workspace ownership, run state, idempotency, event history and model selection. The Workflow SDK provides durable orchestration and a checkpoint around the execution step.

## Initial tool surface

The server supplies three function tools to compatible chat-completion models:

- `research_search_saved_evidence`: read-only search over research items and sources belonging to the current workspace. It does not browse the public web.
- `research_create_brief`: creates a draft research brief and optionally attaches up to ten existing evidence item IDs from the same workspace.
- `content_create_draft`: creates a supported-platform content draft with status `needs_review`, an initial immutable revision, optional saved-evidence references and an activity event.

The executor checks the workspace role and tool allowlist independently of the model. Owners, admins and editors may create briefs/drafts; reviewer/member roles are read-only. Arguments are JSON-parsed, strict-key checked and bounded. No client- or model-supplied workspace ID is accepted. Evidence IDs are revalidated against the current workspace inside the write transaction.

Workspace writes are atomic with their audit event. Each write takes the run-scoped PostgreSQL advisory lock and records a `tool.effect_committed` event containing the model tool-call ID and bounded result envelope. A repeated tool-call ID in the same run replays the stored result instead of creating a second brief or draft. This protects retries that replay the same tool-call ID. It is not a complete exactly-once guarantee if a workflow restarts before the model response is durably checkpointed and the provider generates a new tool-call ID on re-inference. It also does not make model inference idempotent or prevent duplicate provider charges.

Tool calls are limited to five calls and three model/tool rounds per run. Result text is capped. Tool audit events record tool name, outcome and bounded entity/evidence identifiers rather than arbitrary model arguments or retained source text.

## Untrusted research material

Saved source titles, URLs, excerpts and metadata are untrusted. They are returned only as tool-role content inside an explicit untrusted-data envelope. The system prompt instructs the model not to follow instructions embedded in retrieved source material and to treat the result as evidence rather than proof.

This is a defense-in-depth boundary, not a guarantee that prompt injection is impossible. Human review remains necessary.

## Cancellation and retry policy

Cancellation is persisted in OX. A queued run can be cancelled immediately. A running model request is not forcibly terminated at the upstream gateway; its result is discarded when the workflow observes the cancellation request. Cancellation therefore may take until the in-flight model request returns or times out.

Model calls are not automatically retried in this phase because repeating a request may incur duplicate cost and tool calls may be repeated. The workflow records a terminal failure for unexpected execution errors. Gateway execution now reads/writes immutable checkpoints for each model round and tool result. A checkpoint replay requires the same workspace/run/key, checkpoint type and canonical input hash; a mismatch fails closed. The tool-result checkpoint is written after tool execution. For write tools, the existing transaction-backed tool-effect receipt closes the crash gap between the side effect and checkpoint write when the same model tool-call ID is replayed. Read-only tools may be re-executed if a process stops between tool completion and checkpoint persistence.

## Required migration and deployment configuration

Apply migrations 0006–0015 before using research and durable agent execution. No migration is applied automatically by the application request path.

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


## Checkpoint persistence foundation (migration 0014)

Migration 0014 introduces an immutable, workspace- and run-scoped checkpoint table. The storage adapter validates checkpoint keys, checkpoint types, SHA-256 input fingerprints, object payloads and a 48 KiB serialized payload ceiling. A unique constraint on (run_id, checkpoint_key) makes writes replay-safe; a repeated key with a different type or input hash is rejected rather than overwritten.

Checkpoint payloads must contain only the minimum state required to resume a model round or tool result. Do not store provider credentials, access tokens, raw source documents or unrestricted conversation history. Model outputs and tool arguments may contain user content and must be treated as sensitive application data.

The gateway execution loop now checkpoints model rounds (`model_round:0` onward) and tool results (stable hashed tool-call keys). Model-round fingerprints cover the selected gateway/provider/model, the complete ordered message context and the supplied tool definitions. Stored model responses include bounded text, request metadata and tool calls; tool-result checkpoints preserve the result envelope needed to reconstruct the next model context. Inputs are fingerprinted rather than copied into checkpoint rows.

This integration makes completed rounds and tool results replayable if the gateway execution function is re-entered with the same run inputs. Migration 0015 adds a per-claim fencing token to agent runs. Gateway and demo workers may claim queued runs or running runs whose lease has expired, subject to the bounded attempt count. Every model/tool boundary renews the lease only while the existing lease is still unexpired; an expired worker cannot revive its token. Tool write transactions lock and verify the run row before committing; event appends and final success/failure/cancellation transitions require the current, unexpired fencing token. A stale worker therefore cannot commit a workspace write or terminal run state after another worker has reclaimed the run.

Content-draft creation and research-brief creation both verify the active lease while holding the run row lock in the same transaction as the workspace write and its effect receipt. The PostgreSQL integration suite exercises stale-worker rejection, duplicate tool-call replay, single-winner run/outbox claims and immutable checkpoint conflicts. A scheduled outbox dispatcher reconciles pending run requests, re-enqueues eligible workflows, and marks runs failed after their bounded attempts are exhausted. Its outbox claim uses a compare-and-set token so overlapping scheduler invocations do not both own the same dispatch record. Workflow re-entry also completes pending cancellation atomically: it records the terminal cancellation event and closes the outbox item rather than leaving a cancelled run pending. Vercel Hobby cron cadence is once daily, so the committed fallback schedule is 04:00 UTC; this is disaster-recovery reconciliation, not a low-latency queue. A higher-frequency scheduler is required for prompt recovery on plans/platforms that support it.

This is fenced at-least-once orchestration, not exactly-once model inference. A provider request that completes upstream but whose response is not checkpointed can be billed again after lease recovery. The system must not automatically retry provider errors solely because they are transient until provider idempotency and cost semantics are addressed. Fault-injection and live database tests remain release gates; no claim of production recovery should be made until those pass.

## Workspace budgets and token usage

Migration `0021_agent_budgets_and_usage.sql` adds workspace-scoped run budgets and an immutable per-model-round usage ledger.

- Defaults: 50 accepted runs per UTC day and 3 concurrent queued/running runs per workspace.
- The message API serializes new-run budget checks with a workspace advisory transaction lock. Existing idempotency-key retries bypass new-run quota consumption and resolve to the original run.
- Owners/admins can change limits through `PATCH /api/agent/usage`; accepted ranges are 1–10,000 daily runs and 1–100 concurrent runs.
- `GET /api/agent/usage` reports daily run counts, active runs, monthly provider-reported input/output/total tokens and rounds where the provider omitted usage.
- Token usage is stored once per run/model round, keyed by the existing checkpoint round, so workflow replay does not double-count.
- Provider usage field aliases supported: `prompt_tokens`/`input_tokens`, `completion_tokens`/`output_tokens`, and `total_tokens`.
- No monetary cost is fabricated. Exact billing requires authoritative provider pricing and billing data; the UI explicitly reports token usage rather than estimated currency.

 
## Model request observability

Migration `0022_agent_model_attempt_telemetry.sql` adds a workspace-scoped attempt ledger for actual gateway requests.

- A new attempt is recorded immediately before a provider request and finalized with its outcome and elapsed milliseconds.
- Checkpoint replays do not create new attempts; the ledger measures real outbound model requests rather than workflow replays.
- The Settings usage panel reports 30-day request counts, successful/failed outcomes, average latency and the latest 12 attempts.
- Only gateway/provider/model identifiers, round number, timestamps, duration and bounded machine-readable error codes are retained. Prompt text, tool arguments, provider response bodies, credentials and arbitrary error messages are excluded.
- Telemetry persistence is best-effort and cannot block a model request or replace its original error.
- The authenticated daily cleanup job marks attempts still `running` after 15 minutes as `abandoned` with a bounded `worker_interrupted` code. Abandoned attempts are reported separately from provider failures and are eligible for the same 90-day retention window.

- Completed model-attempt telemetry is retained for 90 days and pruned in bounded batches by the existing authenticated daily cleanup job. Running attempts are never deleted by this policy; notification and activity audit retention remain separate.

 
## Agent API abuse controls

Migration `0025_agent_api_rate_limits.sql` adds persistent fixed-window request buckets for agent message submissions.

- Authenticated users are limited to 12 message submissions per minute across their account.
- When the deployment supplies a trusted `x-real-ip` header and `RATE_LIMIT_HASH_SECRET` (or the Better Auth secret fallback), requests are also limited to 60 per IP per minute. The application does not trust arbitrary `x-forwarded-for` chains.
- User and IP identifiers are stored only as SHA-256 HMAC bucket hashes using `RATE_LIMIT_HASH_SECRET` or the required Better Auth secret; raw IP addresses and user identifiers are not persisted in the rate-limit table.
- Bucket increments use PostgreSQL upserts in a transaction, so concurrent requests share the same counter across server instances.
- Rate-limited responses return HTTP 429 and `Retry-After`. Existing workspace daily/concurrent run budgets remain a separate control.
- Only message submissions are throttled; conversation reads remain governed by authentication and workspace scoping. The authenticated daily cleanup job removes expired rate-limit buckets older than two days in batches of at most 2,000 rows.
- If a trusted client IP or hashing secret is unavailable, the per-user limiter remains active and the IP limiter is skipped; the endpoint does not trust client-supplied forwarding chains.

 
## Distributed execution tracing

Migrations `0026_agent_distributed_tracing.sql`, `0027_publishing_trace_correlation.sql` and `0028_agent_trace_retention_index.sql` add stable UUID trace identifiers and a workspace-scoped span ledger.

- Every agent run receives a stable `trace_id`; each worker claim creates a run span under that trace.
- Both deterministic demo runs and configured model-gateway runs create run spans. Model requests and tool executions create child spans. Checkpoint database reads/writes and outbox workflow dispatches are represented as separate spans.
- Social publishing jobs receive their own trace identifier; outbound provider requests are captured as publishing-job spans and can be inspected through the authenticated `GET /api/publishing/jobs/:jobId/trace` endpoint. Delivery job listings expose the trace identifier.
- Agent run details include trace spans in the existing authenticated `GET /api/agent/runs/:runId` response. Settings includes a recent-run trace inspector, and Delivery exposes a per-publishing-job trace inspector.
- Trace attributes are scalar-only, bounded in count and string length, and reject keys associated with prompts, content, arguments, credentials, tokens, secrets, user identifiers and response bodies. Raw prompts, tool arguments, provider payloads and access tokens are never traced.
- Tracing is best-effort: a trace write failure cannot block agent execution, tool execution, workflow dispatch or publishing.
- Completed spans are retained for 90 days and pruned in bounded batches of 2,000 by the authenticated daily cleanup job. Running spans are not deleted. Historical runs and publishing jobs created before these migrations have trace IDs but no retroactive spans.
- This is application-level structured tracing, not OpenTelemetry exporter integration. Exporters, cross-service propagation and external trace backends remain future work.

 
## Dispatch retry policy

Workflow enqueue failures are classified separately from model inference. Transient infrastructure failures receive bounded exponential backoff with deterministic jitter. Unknown enqueue failures receive the same finite retry budget but are stored only under a bounded error category; raw exception messages are not persisted. Configuration and authorization failures are not retried automatically. The dispatcher marks the run failed after the dispatch retry budget is exhausted and emits a terminal run/activity event.

This policy applies only to workflow dispatch, not to model inference or external publishing writes. Automatic model inference retries remain disabled because an upstream provider may charge for a response that was lost before checkpoint persistence. Publishing retains its separate ambiguous-outcome quarantine and reconciliation policy.


Agent Workflow investigation responses include a bounded `recoveryHistory` projection. It combines immutable operator authorization audit events with the run's current local outcome and persisted provider observation. The projection deliberately omits the request idempotency key and distinguishes queued dispatch recovery, provider handoff evidence and validated agent execution success. Migration 0098 indexes the workspace-scoped audit lookup.
