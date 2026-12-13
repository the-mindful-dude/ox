# OX automation and trigger model

## Purpose

OX is an agentic operations platform. An automation describes a governed unit of background work: what starts it, which context it receives, which workflow it executes, what it may read or change, and how the outcome is handled.

The automation model must support social and research workflows without making either a special case in the platform core. A source monitor, customer-feedback triage workflow, recurring report, incident watcher and content pipeline should share the same trigger, run, policy and observability contracts.

This document defines the intended domain model and engineering constraints. It is not a claim that all trigger adapters or automation configuration surfaces are already implemented.

## Implemented foundation (December 2026)

The current branch now includes the first persisted automation-registry slice:

- Workspace-scoped automation definitions with draft/active/paused/archived lifecycle states.
- Immutable version snapshot rows created transactionally with each new definition.
- Typed trigger and autonomy fields, bounded trigger configuration validation, and server-enforced restriction of execution autonomy to observe/prepare until an action catalog and approval evaluator exist.
- A workspace-scoped signal ledger schema with schema version, provenance, event timestamps, correlation/causation identifiers, recursion depth, bounded JSON payload storage and a unique workspace/trigger/deduplication key.
- A signal-envelope validator that binds workspace identity to trusted server context and rejects malformed trigger types, timestamps, provenance, recursion depth and oversized payloads.
- A deterministic internal-event subscription resolver that matches exact event types only for active automations in the signal's workspace, rejects malformed versions/configuration and excessive recursion depth, and emits stable logical-run idempotency keys.
- Authenticated workspace API operations for listing, creating and changing definition lifecycle state, plus an Automations workspace registry/editor surface.

The internal-event path now has a server-only transactional intake module with an explicit producer/event allowlist, bounded payload validation, deduplication, same-workspace subscription resolution and immutable version-pinned dispatch insertion. Real producers are connected at the transaction boundary for content creation/revision/approval/rejection/revision-request/scheduling/unscheduling, research ingestion success/failure, agent run success/failure/cancellation and publishing success/retry/failure/uncertain outcomes. Agent-originated events carry causation and increment recursion depth; events at the configured depth boundary are suppressed to prevent feedback loops. A protected cron endpoint claims due work with PostgreSQL row locks and skip-locked concurrency, reclaims expired claims, fences completion with claim tokens, creates durable agent runs/outbox records, and starts the existing agent workflow. Observe/prepare policies and workspace run budgets are checked before run creation. Queue inspection is workspace-scoped; owner/admin operators can replay dead letters or cancel queued work with audit events. The same protected worker now evaluates active schedule definitions. Schedule cursors are workspace/automation scoped and schedule slots use UTC instants for idempotency while cron fields are matched in the configured IANA timezone. Because the current Vercel Hobby-compatible worker runs daily, the schedule adapter uses an explicit latest-due-slot catch-up policy; it does not promise minute-level delivery. This remains a first execution slice, not a general-purpose background automation runtime. Only server domain code may call the trusted internal producer; it is not exposed as a client API. Signed generic OX webhook intake and the GitHub repository webhook adapter are connected to the durable dispatch queue, and HTTP/keyword monitor conditions emit normalized signals. GitHub repository subscriptions are configured manually at the provider; provider-native installation and subscription lifecycle management are not implemented. Internal-event dispatch and scheduled work still inherit the configured daily Vercel Hobby worker cadence. Generic signed webhook requests attempt an immediate queue wake-up, but scheduled recovery remains authoritative if that attempt fails. Only the reviewed read-only saved-evidence workflow adapter is enabled; workspace-write and external-write actions remain disabled. Do not imply exactly-once side effects or punctual schedule delivery.

The first registry release intentionally permits only observe and prepare autonomy. External writes are denied in the immutable initial policy snapshot. Definitions are workspace-scoped and all mutation operations derive the workspace and principal from the authenticated session rather than request-supplied identifiers.

## Manual execution slice (December 2026)

Active manual-trigger definitions can now be run by an authenticated workspace owner, admin or editor. Each request creates, in one database transaction:

- A normalized internal signal with an idempotency key and provenance.
- A version-pinned automation execution record.
- A dedicated agent conversation and immutable input snapshot.
- A durable agent run, initial timeline event and outbox entry.
- An activity audit event.

The run is started through the existing durable agent workflow and remains visible in the automation run history. The existing workspace run budgets and message rate limits apply. Duplicate requests with the same idempotency key return the original run.

Automation observe mode is enforced in the gateway by withholding all tools. Prepare mode receives only the existing bounded workspace tools, which can search saved evidence and create internal research briefs or content drafts. Publishing, approvals and external writes are not available through this automation path.

This is a deliberately narrow first executable path. Schedule definitions now produce durable version-pinned dispatches; signed generic webhooks and the GitHub repository webhook adapter persist normalized deliveries; trusted internal domain events resolve exact same-workspace subscriptions; and keyword/HTTP monitor conditions can emit signals. These adapters share the durable queue and immutable run snapshots. Delivery cadence and adapter scope remain constrained: the Vercel Hobby worker is daily, GitHub webhook installation is manual, and only the reviewed read-only saved-evidence step adapter is enabled.

## Workspace background-execution control (December 2026)

The workspace has a durable `automation_execution_enabled` control, defaulting to enabled for existing workspaces. Owners and admins can pause or resume it from the Automations workspace.

The setting is enforced at the server-side start and claim boundaries rather than only in the UI:

- Durable dispatch candidates are excluded while execution is paused, and each selected dispatch rechecks the workspace control under the shared workspace advisory lock before its claim is committed.
- Dispatch-to-agent-run materialization rechecks the setting under the same lock. A claim that races with a pause is returned to the queued state without consuming an attempt or losing its dispatch.
- Workflow-step candidate polling excludes paused workspaces, and the authoritative step claim checks the setting again under that lock before moving a step into running state.
- New operator-initiated manual runs are rejected while the control is paused. Idempotent retries of an already-created request still return the original run.
- Workspace queue inspection computes a `held` overlay for queued and still-claimed dispatches while execution is paused. `held` is not a persisted dispatch status: it is a read-model label/count over retained queue rows, and it clears after resume without rewriting dispatch history.
- PostgreSQL fault-injection tests cover both lock orders: dispatch and step claimers wait when the pause owns the workspace advisory lock first, while a pause waits for a claim critical section that acquired the lock first.

Pausing does not delete automation definitions, signals, dispatches, steps or checkpoints. Accepted signals may continue to be persisted, and queued dispatches remain available for processing when execution resumes. The pause does not interrupt agent workflows or adapter calls that were already running when it was applied. Use the individual run-cancellation flow for supported in-flight cancellation; do not treat the workspace pause as a hard emergency stop.

Control changes are owner/admin-only, same-origin mutations and produce activity audit events. The database advisory lock serializes the operator change against dispatch materialization and step claims so a claim that obtains the lock after the pause commit observes the disabled state.

## Core entities

### Automation definition

A versioned, workspace-owned configuration with:

- Stable ID and human-readable name.
- Purpose, description and owner.
- Lifecycle status: draft, active, paused or archived.
- Trigger definition and trigger-specific configuration.
- Workflow definition/version.
- Resource and connector allowlists.
- Tool/action capability policy.
- Autonomy policy and approval requirements.
- Budget, concurrency and rate-limit policy.
- Failure, retry, timeout and escalation policy.
- Creation/update metadata and immutable published versions.

Editing an active automation must not silently mutate an in-flight run. A run captures the automation version and resolved configuration snapshot used at dispatch time.

### Trigger

A typed declaration of when work may begin.

| Trigger | Description | Delivery concerns |
|---|---|---|
| Manual | A person starts work in the workspace or via an API. | Authenticated principal, authorization, request idempotency. |
| Schedule | A one-time or recurring time-based event. | IANA timezone, DST, missed-run policy, schedule idempotency. |
| Webhook | An external service sends an event. | Signature validation, replay protection, payload size, deduplication. |
| Integration event | A connector observes a normalized provider event. | Provider cursor, duplicate/out-of-order delivery, reconnect behavior. |
| Monitor condition | A poller or stream detects a change or threshold. | Check interval, baseline, hysteresis, false-positive suppression. |
| Internal event | A domain lifecycle event starts follow-up work. | Event versioning, loop prevention, causation and correlation IDs. |

A trigger adapter validates its source, transforms the input into a normalized signal and persists the signal before execution is dispatched. The adapter does not call an LLM or perform business actions directly.

### Signal envelope

A normalized signal should carry:

- Signal ID and schema version.
- Workspace and automation scope resolved by trusted server-side context.
- Trigger ID and trigger type.
- Source/connector identity.
- Event type and event time, plus received time.
- Stable deduplication key where the source provides one.
- Minimal validated payload or a reference to a separately stored payload.
- Correlation and causation IDs.
- Provenance and trust classification.

Never trust a workspace ID, role, approval state, connector identity or action permission supplied by an untrusted webhook body.

### Monitor

A monitor is a long-lived observer that emits signals. It defines:

- What is observed and through which connector.
- Polling/streaming strategy and checkpoint/cursor.
- Baseline or prior observation state.
- Change detection and threshold policy.
- Quiet periods, hysteresis and duplicate suppression.
- Failure/backoff and stale-monitor behavior.
- Data retention and access policy.

A monitor should not repeatedly invoke an agent just because a poll succeeded. It emits work only when its configured condition is met or a diagnostic event needs attention.

### Workflow and action

A workflow is a versioned sequence or graph of typed steps. A step may read data, normalize it, compare state, call an agent, create an internal artifact, request approval, execute an authorized connector action, verify a result or notify a person.

An action contract declares:
- Input/output schema and size limits.
- Required capability and minimum workspace role.
- Whether the action is read-only, internal-write, external-write or restricted.
- Idempotency strategy and duplicate behavior.
- Timeout and retry classification.
- Approval requirement.
- Audit event and safe trace attributes.

Do not create a generic unrestricted "execute arbitrary code" tool as a shortcut for integrations. Connectors and tools must expose narrow, reviewable operations.

### Automation run

Each accepted signal or manual start creates a durable run with:

- Workspace, automation ID and immutable automation version.
- Trigger/signal reference and idempotency key.
- Requesting principal or trusted system actor.
- Input snapshot or safe payload reference.
- State, attempt counters, leases and cancellation state.
- Ordered run events and trace correlation.
- Result summary, bounded error category and timestamps.

The run lifecycle should distinguish queued, running, waiting-for-approval, succeeded, failed, cancelled and skipped/deduplicated outcomes. A retry is a new attempt within the same logical run unless the business operation requires a distinct run.

## Execution pipeline

1. **Receive:** authenticate or validate the trigger source.
2. **Normalize:** validate schema, timestamps, source identity and bounded payload.
3. **Resolve:** find active automation versions subscribed to the signal.
4. **Authorize:** check workspace state, trigger permission, connector scope and automation policy.
5. **Deduplicate:** atomically enforce source event and run idempotency.
6. **Persist:** write the signal, run and outbox event in one transaction.
7. **Dispatch:** claim durable work using bounded leases and compare-and-set semantics.
8. **Execute:** load the immutable configuration snapshot, gather context and execute policy-checked steps.
9. **Gate:** pause for human approval before any configured approval-gated action.
10. **Verify:** record the provider/internal outcome and reconcile ambiguous effects.
11. **Complete:** persist run state, activity, notifications and trace spans.

The transactional outbox separates event acceptance from worker availability. A trigger must not be considered successfully processed merely because an HTTP request returned 2xx before durable persistence.

## Autonomy and action policy

Every automation must declare its autonomy policy. A useful starting classification is:

- **Observe:** read and report; no writes.
- **Prepare:** create internal drafts, briefs, tasks or recommendations.
- **Execute approved actions:** perform only actions covered by a current approval.
- **Bounded autonomous actions:** perform explicitly allowlisted, reversible, low-impact actions within defined limits.
- **Restricted:** require a privileged operator or remain unavailable.

Policies are enforced by server-side action adapters and repositories, not by prompt wording. A model can propose an action but cannot elevate the automation's permission level.

Approval records should bind to the exact action input or immutable artifact revision, the target account/resource, the automation version and the approving principal. Material changes invalidate the approval.

## Retry and delivery semantics

Retries are classified by operation type:

- Safe transient reads and internal dispatch operations may use bounded exponential backoff with jitter.
- Validation, permission, configuration and policy failures should not be retried automatically without a configuration change.
- Model inference retries need separate cost and idempotency treatment; a provider may bill twice if a response was lost before checkpoint persistence.
- External writes without provider idempotency must not be blindly replayed after an ambiguous response.
- Each retry must preserve logical idempotency and record attempt history.

The platform provides at-least-once orchestration where the underlying service permits it. It must not promise exactly-once side effects without provider-level guarantees.

## Event-loop and recursion controls

Internal events can create automation chains. To prevent accidental feedback loops:

- Carry causation and correlation IDs through every child run.
- Track trigger depth and enforce a configurable maximum.
- Detect repeated automation/event pairs within a bounded time window.
- Support explicit allow/deny rules for an automation triggering itself.
- Apply workspace-level concurrency and event-rate budgets.
- Provide a pause/kill switch for an automation and, separately, for a workspace's background execution.

## Multi-tenant security

- Every definition, signal, monitor, run, event and artifact is workspace-scoped.
- The workspace is resolved from the authenticated user or a verified integration binding, never from model-generated arguments.
- Connector credentials are resolved server-side and scoped to the owning workspace and account.
- Cross-workspace automation references are rejected.
- Webhook secrets and raw payloads are not written to logs or traces.
- External content is untrusted and cannot alter tool policies.
- Audit events identify the initiating principal or system trigger and the resulting action.

## Initial automation templates

The platform should ship with templates that demonstrate the breadth of the same engine:

1. **Source change monitor:** poll an allowlisted source, detect new items, summarize changes and notify.
2. **Competitor intelligence digest:** collect configured competitor signals, deduplicate evidence and prepare a recurring brief.
3. **Service health monitor:** check an endpoint, suppress transient failures, create an incident and notify.
4. **Customer feedback triage:** classify incoming feedback, create a task and route it to a team.
5. **Content operations:** turn a brief into platform-specific drafts and require revision-bound approval before publishing.
6. **Recurring operational report:** gather validated metrics, compare periods and distribute an authorized report.

Templates are versioned starting points, not privileged code paths. They use the same trigger, action, policy and audit contracts as user-created automations.

## Delivery sequence

1. Define automation/trigger/signal/run domain contracts and versioning rules.
2. Add workspace-scoped persistence, idempotency constraints and transactional event intake.
3. Add manual and schedule triggers using the existing durable run/outbox pipeline.
4. Add webhook signature verification and integration event adapters.
5. Add monitor cursors, baseline storage, change detection and suppression.
6. Add a visual automation builder and run timeline.
7. Add connector/action catalog, capability policy editor and approval gates.
8. Add event-loop protection, pause controls, dead-letter handling and operator diagnostics.
9. Add reusable templates and cross-workspace administration where team workspaces exist.

Each stage requires PostgreSQL concurrency tests, tenant-isolation tests, permission tests and recovery tests before it is considered complete.

## Signed inbound events and monitoring

Webhook and integration-event definitions can provision one workspace-scoped endpoint. Owners/admins generate or rotate a random signing secret; the secret is encrypted at rest with the existing AES-256-GCM credential vault and is returned only once. Generic OX delivery requires `X-OX-Timestamp`, `X-OX-Signature: sha256=<hex HMAC-SHA256>` and optionally `X-OX-Delivery`; the signature covers `<timestamp>.<exact raw body>`, and the authentication timestamp must be within five minutes. GitHub-native delivery instead verifies `X-Hub-Signature-256` over the exact raw body and validates `X-GitHub-Delivery`; it does not use the OX timestamp headers. Both modes cap payloads at 64 KiB, validate event names and deduplicate delivery keys per endpoint. A signed top-level `occurredAt` field may carry the producer's RFC3339 event time; when valid it is stored as `occurred_at`, while `received_at` remains database-assigned. When absent, OX uses the authenticated timestamp for generic requests and intake time for GitHub deliveries. Malformed `occurredAt` values are rejected instead of silently rewritten. Revocation is immediate. Integration-event automations additionally enforce their configured event-type allowlist and connector ID.

Accepted signed deliveries are committed as normalized signals plus immutable version-pinned dispatch records. The endpoint then attempts to wake the durable queue worker in the request; if that attempt fails, the durable queue remains and the scheduled worker can retry. This is best-effort near-real-time dispatch, not an exactly-once execution guarantee.

Monitor-condition definitions currently evaluate keyword conditions (`any` or `all`) against research entries from a selected workspace research source. Matching content hashes become stable idempotency keys, and signal/dispatch creation shares the research-ingestion transaction. Research source polling remains on the daily Vercel Hobby cron schedule.

## Higher-frequency worker deployment

`POST /api/cron/automation-dispatch` is an authenticated external scheduler entry point. It accepts either `AUTOMATION_WORKER_SECRET` or `CRON_SECRET` (the dedicated secret is preferred for external schedulers), and evaluates due schedules before draining the queue. Configure an external scheduler to POST at the required cadence to obtain higher-frequency schedule/monitor dispatch. This repository change does not provision an external scheduler; the checked-in Vercel cron remains daily on Hobby-compatible settings. Do not describe the system as minute-accurate until a scheduler is configured and operational.

Webhook secret management requires `OAUTH_ENCRYPTION_KEY` (32-byte base64 key). `AUTOMATION_WORKER_SECRET` is optional and should be a high-entropy secret distinct from user-facing webhook signing secrets.

GitHub repository webhook deliveries are supported as a provider-specific integration-event adapter. The endpoint verifies GitHub raw-body HMAC signatures, validates delivery UUIDs, maps an explicit event allowlist to github.<event>, and checks the automation connectorId and event subscription before creating a durable dispatch. Repository webhook creation and event selection remain manual in GitHub; GitHub App installation and subscription lifecycle management are not implemented. See docs/GITHUB-WEBHOOKS.md.


## HTTPS endpoint monitors

The `monitor_condition` trigger also supports `monitorType: "http_endpoint"` for public HTTPS availability, exact status, latency, required-text and optional content-change checks. Polling state is workspace/automation scoped and durable. See [HTTP monitoring](./HTTP-MONITORING.md) for configuration, security boundaries and scheduler cadence.


## Automation run execution timeline

The workspace-scoped run-history endpoint assembles one chronological view across signal intake, dispatch lifecycle, agent events, workflow-step lifecycle, approval decisions and immutable checkpoint outcomes. The response includes only step execution metadata needed for an operator to understand progress: action/version/class, attempt count, status, shortened input hash, bounded error code, approval decision and checkpoint outcome. Raw step input snapshots, checkpoint outputs, claim tokens, lease tokens and approval actor identifiers are not exposed.

Timeline ordering uses persisted timestamps. Records with invalid timestamps are excluded rather than producing unstable ordering.
