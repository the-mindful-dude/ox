# Architecture

## Architectural objective

Deliver web, Android and future API clients without duplicating business logic. Clients are thin presentation layers over one authenticated application API. The backend owns business rules, persistence, integrations, research, automation definitions, trigger intake, monitoring, durable agent work and scheduled/event-driven execution.

OX is an agentic operations platform, not a social media application with an attached chatbot. Social publishing and research are solution areas built on common platform capabilities: signals, automation definitions, durable runs, tools, connectors, policies, approvals and operational telemetry.

The architecture distinguishes three planes:
- **Control plane:** workspace configuration, automation versions, trigger subscriptions, connector grants, tool policies, budgets, approval rules and access control.
- **Execution plane:** event intake, signal normalization, run creation, dispatch, agent/tool execution, checkpoints, side effects and completion.
- **Operations plane:** retries, recovery, tracing, audit, notifications, retention, alerting and operator controls.

The control plane defines what may happen. The execution plane performs the work. The operations plane makes it inspectable and recoverable.

## Logical layers

```text
Web / Android / API clients
             |
      Authenticated API
             |
    Auth + workspace policy
             |
    Control plane services
    |   automation definitions
    |   trigger subscriptions
    |   connector grants
    |   tool/action policies
    |   approval + budget rules
             |
    Event intake and monitors
             |
    Signal normalization + dedupe
             |
    Transactional outbox / durable queue
             |
    Agent runtime + workflow engine
       |        |          |
     Tools   Model gateway Connectors
       |        |          |
    Domain application services
             |
      Repositories / PostgreSQL
             |
    Audit, events, traces, notifications
             |
       Operations and recovery
```

## Automation and event-driven execution

The automation layer is a first-class platform boundary. It must not be implemented as a collection of unrelated cron routes or model prompts.

- Trigger adapters accept manual, scheduled, webhook, integration, monitor-condition and internal domain events.
- Each adapter authenticates or validates its source and emits a normalized, workspace-scoped signal.
- Signal intake validates schema and size, resolves active automation versions, applies idempotency and persists the signal/run/outbox transactionally.
- The dispatcher claims durable work and starts an execution using an immutable automation version snapshot.
- Monitors maintain source cursors or baselines, compare observations and emit signals only when a configured condition is satisfied.
- Workflow steps call application services through narrow ports. A model may select among allowed tools, but it cannot define new capabilities or bypass authorization.
- Internal event chains carry causation/correlation IDs and bounded depth to prevent automation loops.

See [AUTOMATION-MODEL.md](AUTOMATION-MODEL.md) for the domain model and lifecycle.

## Target monorepo boundaries

| Package | Owns | Must not depend on |
|---|---|---|
| `domain` | Entities, value objects, invariants, state transitions | React, SQL, provider SDKs |
| `application` | Use cases, orchestration, port interfaces | UI framework, concrete database |
| `agent-runtime` | Agent run lifecycle, task orchestration, scheduling contracts | Client-side state |
| `research` | Source normalization, evidence, ranking and citations | Social publishing SDKs |
| `integrations` | X, LinkedIn, Meta, daily.dev, RSS and web adapters | UI components |
| `data` | Repository implementations, migrations, transaction boundaries | UI |
| `ui` | Shared tokens, accessible primitives and responsive patterns | Domain rules |
| `apps/web` | Web routes and browser composition root | Provider-specific business rules |
| `apps/android` | Android navigation, native capabilities and client API | Duplicate domain/use-case code |

## Dependency rule

Dependencies point inward:

`apps → application → domain`

Adapters implement ports declared inward and are selected at the composition root:

`application ← integrations/data`

The domain never imports an SDK, database driver, React component or Floot-specific API. A provider replacement must not require rewriting use cases.

## Client strategy

- Web is the primary responsive application.
- Android is a native shell/client, not a second backend.
- Shared API contracts are generated or maintained from the same server schemas.
- Push notifications are delivery hints; the API remains the source of truth.
- Authentication, authorization, approval and agent execution are server-side.
- Do not put provider secrets or refresh tokens in either client.

A shared React UI package may be used where practical, but native navigation and platform-specific interactions can differ. Sharing domain logic is mandatory; forcing every UI component to be cross-platform is not.

## Agent execution

An agent request creates or resumes a durable conversation/run. Each turn is a bounded task. Tool calls are validated by a server-side capability policy. Long work is checkpointed and resumed through background tasks. See [AGENT-RUNTIME.md](AGENT-RUNTIME.md).

## Data ownership

Every workspace-owned record includes a workspace identifier. Repositories require an authenticated workspace context. Background jobs carry the workspace and principal identifiers captured at scheduling time; they never trust a workspace ID supplied by a prompt or external source.

## Integration boundary

Each integration implements a capability-specific port, such as `SocialPublishingProvider` or `ResearchSourceProvider`. Avoid a single generic adapter with dozens of optional methods. Capability and permissions are explicit per provider.

## Failure and observability

- Persist run status, attempt count, timestamps and sanitized error category.
- Use idempotency keys for scheduled runs and publishing.
- Retry only transient failures with bounded exponential backoff and jitter.
- Do not retry permission, validation or policy failures automatically.
- Store correlation IDs across API request, agent run, tool call and provider request.
- Never log OAuth tokens, passwords, raw authorization headers or private content unnecessarily.


## Web identity and persistence composition

The web application uses Better Auth for identity and sessions, Neon PostgreSQL for storage, and Drizzle ORM for typed queries. The database client is created lazily and only on server-side request paths.

The request flow is:

1. Better Auth verifies the session cookie and resolves the user.
2. OX's workspace resolver finds or provisions the user's personal workspace and membership.
3. Application API handlers derive the workspace from that membership; request payloads cannot select the tenant.
4. Drizzle repository operations include the resolved workspace ID in their filters.
5. Sensitive mutations enforce workspace roles and same-origin checks.
6. Approval state changes, approval records and audit events are committed in one PostgreSQL statement.

proxy.ts performs only a fast session-cookie presence check. It is not an authorization boundary; server pages and route handlers perform the actual Better Auth session lookup. This avoids database calls in Next.js request interception.


## Agent runtime and model gateway boundaries

OX distinguishes the agent runtime from the model gateway and the model provider:

OX application, policy and persistence
  -> Agent runtime port (eve candidate, Cloudflare runtime, or own worker)
  -> Model gateway adapter (Vercel AI Gateway or Cloudflare AI Gateway)
  -> Upstream model provider (OpenAI, Anthropic, Google, Workers AI and others)

- OX owns product state: workspace authorization, conversations, messages, run identity, idempotency, approvals, activity and content records remain in OX PostgreSQL.
- Agent runtime owns execution mechanics: tool loop, checkpoints, workflow resumption, schedules and channels. A runtime adapter must carry OX workspace/principal/run correlation and call OX application services for every privileged action.
- Model gateway owns inference routing: catalog resolution, credentials, upstream routing, billing, gateway-specific telemetry and optional provider fallback.
- Model provider/model is a per-workspace selection: it is resolved and validated server-side. The provider/model selection is copied into the run input snapshot, so an in-flight or historical run never changes when workspace defaults change.

The current gateway adapters use Vercel AI Gateway's OpenAI-compatible model catalog/completions API and Cloudflare AI Gateway's OpenAI-compatible chat completions API. Cloudflare's account model search is a Workers AI catalog; third-party model IDs can be selected through an explicit provider/model identifier. This catalog difference is deliberate and visible in the settings UI.

Deployment credentials are shared server-side gateway credentials in the current implementation. OX does not yet provide per-user BYOK. No gateway key, provider token or OIDC token is stored in PostgreSQL workspace preferences or returned to browser clients.

Vercel eve is being evaluated as an agent-runtime option because it offers durable sessions, tools, skills, subagents and schedules. It must not become a source of truth parallel to OX. The integration decision is gated on a spike proving that OX conversations/runs remain authoritative, all tools use OX authorization, gateway choice is resolved from the OX run snapshot, and cancellation/recovery/observability meet OX's requirements. Cloudflare Agents/Workflows and a custom worker remain viable alternatives.


## OX v1 conversation-first client architecture

The authenticated client is organized around a durable conversation, not around a dashboard that exposes every domain module. Chat is the default route. The initial entry state presents the composer as the primary action; after first submission, the client transitions to the persisted conversation route. The submitted message and run are created through the existing OX application API and must not be duplicated during navigation.

The proposed primary tabs are Chat, Work and Automations. These are navigation projections over existing domain capabilities, not new independent business domains. Research, sources, content, approvals, calendar, delivery, incidents and connections open as contextual artifact/detail views or settings surfaces. Route migration must preserve existing records, authorization and deep links.

The composer plus menu is a contextual resource launcher for attachments, research context, connected integrations, capability inspection and agent preferences. It does not authorize actions. The server remains authoritative for workspace membership, connector grants, tool allowlists, action classification, approval and execution policy.

## Conversation, activity and artifact boundaries

- Conversation/message/run persistence and route orchestration are separate from message presentation.
- Composer state and submission behavior are separate from the plus-menu resource/configuration UI.
- Execution event normalization and replay protection are separate from ambient activity-card presentation.
- Response schema validation and version negotiation are separate from individual artifact renderers.
- Research planning, retrieval, evidence evaluation and report composition are application capabilities, not React component logic.
- Artifact renderers are client presentation adapters over validated typed data. They do not execute model-provided code or own business state.

## Typed rich-response contract

Agent responses may contain a sequence or composition of versioned typed blocks. A block identifies an allowlisted renderer, validated payload and optional semantic layout hints. Supported layout hints may include center, top, bottom and left placement, grouping, emphasis and bounded size variants. The client maps these hints to responsive layout regions; it does not honor arbitrary model-supplied CSS, absolute coordinates or executable markup.

Each renderer owns its schema, validation, accessibility behavior, loading/error/empty states and safe fallback. Unknown block types degrade to readable text or a safe unsupported-artifact message. Payloads are bounded by size, depth and type-specific limits. External URLs are scheme-validated. Interactive blocks invoke authenticated application APIs and re-check authorization server-side.

## Background activity projection

The chat may show subtle ambient activity cards around the conversation while a durable run is active. These are projections of persisted/streamed agent, tool and research events. Event contracts include stable IDs, run/conversation correlation, timestamps, operation type and bounded safe display metadata. Client projections must tolerate duplicate, delayed and out-of-order delivery, reload and reconnect. When detailed events are unavailable, the client shows only the coarse run state; it must not synthesize fake research steps or progress.

Ambient visuals remain secondary to conversation content, accessible without motion, and respect reduced-motion preferences. They do not create a parallel event store or replace the detailed run/audit history.

## Shared capability contracts

Interactive agent execution and automation execution should consume shared capability definitions and application operations wherever semantics match. A capability contract includes version, input/output schema, action class, permission requirements, invocation mode, approval policy, idempotency behavior, timeout/retry behavior and audit semantics. The model may choose only from the server-provided authorized set. Capability selection is not authorization.

## Research orchestration boundary

Research is a conversational use case over the research domain and source adapters. The agent plans a bounded task; application services discover/retrieve available sources, normalize material, preserve provenance, extract and compare claims, and compose a report. Source adapters remain behind integration ports. Search over saved evidence, configured-source ingestion and live public-web discovery are distinct operations and must be represented separately in capability contracts and user-facing claims.

A research artifact retains references to source/evidence records and the originating conversation/run. Claims without retrieved supporting evidence must be labeled as analysis, inference or uncertainty rather than presented as sourced fact.


## Public API and external clients

The public API is a first-class transport boundary over OX application services. Web, Android and external clients must converge on the same use cases and domain contracts; API handlers must not implement their own agent, research, automation or authorization logic.

The initial versioned API should provide stable contracts for:
- Authentication and principal/workspace scope.
- Conversation creation and continuation, message submission and history.
- Durable run submission, status, cancellation and event observation.
- Artifact and evidence-linked result retrieval.
- Capability discovery, schemas and availability metadata.

Long-running agent work is asynchronous. A request submits or resumes a durable operation and returns a stable identifier; execution continues independently of the caller's HTTP connection. Clients can poll status or subscribe through a reliable event/webhook mechanism. Delivery is at-least-once; consumers and OX handlers must use stable event identifiers, deduplication and idempotent processing.

Security and operational controls apply equally to all clients: scoped credentials or OAuth, revocation, least privilege, workspace/principal binding, capability authorization, connector grants, approvals, budgets, audit, idempotency, cancellation, payload bounds, rate limits and concurrency limits. Never expose internal database structures, raw provider credentials or unrestricted internal tools.

For scale, keep API request handling stateless where practical and rely on durable shared persistence and queue/worker abstractions for execution. Instrument latency, error rates, queue depth, run duration, usage and provider cost with secret-safe telemetry. Version contracts and document compatibility/deprecation policy. Preserve modular service boundaries, but do not split into microservices without measured evidence that independent deployment or scaling is needed.

The public API MVP is tracked in [issue #73](https://github.com/the-mindful-dude/ox/issues/73). It is planned work; current API availability must be verified before being advertised.
