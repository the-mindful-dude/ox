# Architecture

## Architectural objective

Deliver web and Android clients without duplicating business logic. Both clients are thin presentation layers over one authenticated application API. The backend owns business rules, persistence, integrations, durable agent work and scheduled execution.

## Logical layers

```text
Web client ───────┐
                  ├── Application API ── Auth / Workspace context
Android client ───┘         │
                            ├── Application use cases
                            │     ├── Brand management
                            │     ├── Research orchestration
                            │     ├── Content generation
                            │     ├── Approval lifecycle
                            │     └── Publishing orchestration
                            │
                            ├── Agent runtime / durable task queue
                            ├── Integration ports
                            │     ├── Social platform adapters
                            │     ├── Research source adapters
                            │     └── AI model adapters
                            └── Repository ports
                                  └── PostgreSQL / object storage
```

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
