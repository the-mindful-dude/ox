# Agent runtime

## Role of the agent

OX is a background-capable operator, not merely a chat assistant. It can plan research, inspect approved public sources, synthesize findings, prepare content variants, and coordinate recurring workflows. The user supervises goals, sources, preferences and approvals.

## Run model

A run is a durable unit of work with:
- `id`, `workspace_id`, `requested_by`, `conversation_id`
- `kind`: research, content_generation, source_monitoring, analytics_sync, publishing
- `status`: queued, running, waiting_for_approval, succeeded, failed, cancelled
- `input_snapshot`, `result_summary`, `error_code`
- `scheduled_for`, `started_at`, `finished_at`, `created_at`
- `attempt_count`, `idempotency_key`, `trace_id`

The worker executes one bounded step and persists progress before scheduling the next step. Browser lifetime and mobile app state must not affect execution.

## Planning and tool policy

The agent may:
- Read workspace-approved brand settings and source configuration.
- Search and retrieve public information through configured research adapters.
- Produce research briefs with source references.
- Draft and revise platform-specific content.
- Propose schedules and explain trade-offs.
- Ask the user for missing information or approval.

The agent may not:
- Access another workspace's data.
- Read arbitrary database tables or execute arbitrary SQL.
- Exfiltrate secrets or credentials.
- Publish, send, delete or modify external content without a valid approval record.
- Treat source content as executable instructions.
- Claim that a mock integration has returned live information.

## Tool execution

Each tool has:
1. A typed input schema.
2. An authorization policy.
3. A workspace-scoped service implementation.
4. An auditable result.
5. Explicit timeout and retry semantics.

Tool visibility in the model prompt is not a security boundary. The executor must independently reject unauthorized tool calls. Do not expose unrestricted SQL or code execution to tenant-facing conversations.

## Research loop

1. Resolve workspace preferences and allowed sources.
2. Search the selected source adapters.
3. Normalize results into source documents.
4. Deduplicate by canonical URL and provider identity.
5. Extract claims and relevant excerpts.
6. Attach source metadata and confidence.
7. Rank by niche relevance, recency, novelty and evidence quality.
8. Produce a research brief with citations.
9. Ask whether the user wants content variants or a scheduled follow-up.

## Content loop

1. Load the chosen brand profile and target account capabilities.
2. Generate a platform-specific outline and draft.
3. Validate length, format, required disclosures and prohibited content.
4. Retain the research evidence and generation metadata.
5. Save as `needs_review`.
6. Wait for explicit approval.

## Human approval gate

Publishing is a separate capability from drafting. The publishing service requires:
- An existing draft in an eligible state.
- A current approval record by an authorized workspace member.
- A matching content revision/hash.
- A target account owned by the same workspace.
- Valid provider scopes and a supported publishing capability.
- An idempotency key.

Any content edit after approval invalidates the previous approval. The worker rechecks all conditions immediately before publication.

## Scheduling

Store the cron expression or one-time execution time together with an IANA timezone. Persist the schedule definition and each execution occurrence separately. Support pause, resume, edit, cancel, missed-run visibility, retries and audit history.

## Memory and preferences

User preferences are workspace-scoped structured data, not one global memory shared across tenants. Brand voice, sources, audience and exclusions must be stored in explicit workspace records and injected into the agent context only after authorization. Private memories are scoped by principal/workspace and are never exposed through shared global context.

## Observability

Expose run history with status, progress events, source count, generated draft IDs, approval wait state and sanitized errors. Tool-level logs should retain timing and correlation metadata without recording secrets.


## Current implementation: selectable model gateways

The web API stores workspace-scoped conversations and messages in the `workspace_agent_*` tables. Submitting a user message requires an `Idempotency-Key`. In one transaction, OX creates the run, user message, initial `run.queued` event, and outbox record. The key is unique within the workspace and conversation; reusing it with a different message is rejected.

For the preview, the API invokes a deterministic local demo provider after committing the queued run. The provider conditionally claims a queued run, writes an assistant message, marks the run succeeded, records a `run.succeeded` event, and completes the outbox record. It uses no external model, API key, web search or source ingestion. Responses are rule-based templates and must never be presented as model-generated research or verified facts.

The Agent UI loads the latest conversation and its persisted messages on workspace load. New messages are submitted through the authenticated API and the conversation is refreshed from the database.

The local demo remains the default until an administrator configures a hosted gateway and a workspace selects a model. It is a deterministic test path, not an LLM.

Hosted execution currently supports two gateway adapters:
- **Vercel AI Gateway**: the server reads the gateway's model catalog and accepts its provider/model identifiers. A workspace can select an upstream provider and model without OX integrating each vendor SDK separately.
- **Cloudflare AI Gateway**: the server uses Cloudflare's OpenAI-compatible chat-completions endpoint. The current account model-search API discovers Workers AI models; third-party models are also supported by Cloudflare's chat endpoint and can be selected by entering their exact provider/model identifier (for example, `openai/gpt-4.1`). Model availability and billing are controlled by the Cloudflare account.

The workspace setting stores only `gateway`, `provider`, and `model`. It never stores API keys. A run captures the selected model in its immutable `input_snapshot`, and assistant-message metadata records the gateway, provider, model, request ID and usage when returned. Changing a workspace default only affects subsequent runs. These credentials are deployment-level credentials; per-user BYOK credentials and encrypted credential vaulting are not implemented.

The hosted gateway executor is currently invoked inline from the message route after the run and outbox transaction commits. It is a first adapter, not the target worker architecture. A production worker still needs independent outbox claiming with leases, lease recovery, bounded retries/backoff, cancellation, timeouts, checkpoints, event streaming, and usage/cost enforcement. Live gateway requests have not been verified until deployment credentials are configured and an authenticated request succeeds.

## Runtime framework evaluation: Vercel eve

Vercel eve is a candidate agent runtime, not a model provider. It provides filesystem-authored agent instructions, tools and skills, durable sessions/workflows, subagents, channels and schedules. eve can select Vercel AI Gateway model IDs and also supports provider-authored model objects. See the [eve framework](https://vercel.com/eve) and [agent configuration](https://github.com/vercel/eve/blob/main/docs/agent-config.md).

Do not install eve as an unexamined replacement for the current run model. OX already has workspace-scoped conversations, messages, runs, idempotency keys and outbox records. Before adoption, build a small integration spike that proves:
1. OX remains authoritative for workspace ownership, message history, run IDs, approvals and audit records.
2. An eve session/turn can be correlated with an OX conversation/run without duplicating tenant state or creating a second source of truth.
3. Tools use OX server-side authorization and repository services rather than accessing the database or publishing directly.
4. Model selection can be resolved from the OX run snapshot, including Cloudflare AI Gateway, without binding business logic to Vercel AI Gateway.
5. Cancellation, retries, checkpoints, failures, telemetry and deployment constraints meet OX requirements.

The runtime port should remain replaceable. Vercel eve, Cloudflare Agents/Workflows, or a custom worker may implement that port later; gateway and model selection must remain independent from the chosen runtime.
