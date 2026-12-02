# OX

**An agentic operations platform for work that needs to keep moving.**

OX is a configurable system for building, running and supervising AI-assisted operations. It connects signals, context, decisions and actions into durable workflows that can run in the background—on a schedule, when an event occurs, when a monitored condition changes, or when a person asks it to act.

Social media management and research are important applications of OX, but they are not the product boundary. The same platform is intended to support market and competitor intelligence, operational monitoring, recurring reporting, content workflows, knowledge operations, customer and community workflows, internal task coordination and other domain-specific automations.

OX is designed for more than answering prompts. It is intended to observe, investigate, plan, execute permitted actions, verify outcomes, report results and continue operating under explicit policies and human oversight.

---

## The idea

Most AI products begin and end with a conversation: a person asks, a model answers, and the work stops when the chat ends.

OX is built around a different operating model:

1. **Observe** — receive a scheduled check, webhook, integration event, monitored source update or manual request.
2. **Understand** — gather relevant workspace context, inspect permitted data and determine what changed.
3. **Decide** — select a configured workflow and determine which actions are allowed under its policy.
4. **Act** — execute approved tools and integrations, create or update work, and coordinate follow-up steps.
5. **Verify** — inspect action outcomes, persist evidence and execution state, and identify incomplete or ambiguous work.
6. **Report** — notify the right people, request approval where required, and retain an inspectable history.

This is a closed operational loop, not an unrestricted autonomous agent. Workflows are bounded by capabilities, permissions, budgets, approval requirements, retry rules and audit history.

## What OX can be used for

OX is a horizontal platform. A workspace can configure different agents and workflows for different operational domains without changing the platform's identity.

### Social media and brand operations
- Monitor selected feeds, publications, topics and other approved sources.
- Research trends and emerging conversations.
- Prepare evidence-backed briefs and platform-aware content.
- Maintain brand voice, editorial rules and content calendars.
- Route drafts through review and approval.
- Schedule and coordinate supported social publishing integrations.
- Track delivery outcomes and reconcile ambiguous provider responses.

### Research and intelligence
- Monitor industry publications, competitors, products, technologies and topics.
- Detect relevant changes across configured sources.
- Collect, normalize, deduplicate and organize evidence.
- Produce recurring intelligence briefs and change summaries.
- Highlight new findings, unresolved questions and source limitations.
- Notify people when configured thresholds or topics are detected.

### Operations and monitoring
- Check configured services, data feeds, business signals or operational endpoints.
- Detect threshold crossings, missing data, stale information or unusual changes.
- Create an incident or task, gather diagnostic context and notify responsible people.
- Run bounded follow-up checks and escalate when a condition persists.
- Maintain an execution history so an operator can understand what happened.

### Knowledge and internal workflows
- Organize incoming information into structured records.
- Summarize documents, conversations and updates from connected sources.
- Route requests to the right workflow or responsible person.
- Prepare reports, action lists and handoff notes.
- Keep recurring administrative and coordination work moving.

### Customer, community and product workflows
- Monitor approved feedback channels and community sources.
- Classify incoming feedback and identify recurring themes.
- Summarize customer issues and product requests.
- Prepare responses or internal tasks for review.
- Track follow-up actions and surface unresolved items.

These are product applications and design targets, not a claim that every connector or action is currently available. Each integration and workflow must be implemented, permissioned and verified before it is enabled.

---

## The OX operating model

OX separates the configuration of work from the execution of work.

| Concept | Meaning |
|---|---|
| **Workspace** | The security, ownership, configuration and data boundary for a person or team. |
| **Agent** | A configured problem-solving capability with a purpose, context, instructions and permitted tools. |
| **Automation** | A reusable definition of when work starts, what the agent should do, which resources it may access and how outcomes are handled. |
| **Trigger** | The event or condition that starts an automation. |
| **Monitor** | A recurring or event-driven observer that checks a source or condition and emits normalized signals. |
| **Workflow** | The ordered or conditional steps that transform a trigger and context into an outcome. |
| **Run** | One durable execution of an automation or user-requested task, with state, attempts, events and traceability. |
| **Tool / Action** | A narrowly scoped operation exposed to an agent through a server-enforced capability contract. |
| **Connector** | An adapter to an external service, data source or provider. |
| **Policy** | Rules that constrain data access, tools, approvals, budgets, retries and external side effects. |
| **Approval** | An explicit human decision required before a consequential action may proceed. |

### Trigger model

The long-term trigger model is intentionally broader than a cron scheduler:

- **Manual:** a user starts a task from the workspace or an agent conversation.
- **Scheduled:** a one-time or recurring run starts at a configured time and timezone.
- **Webhook:** an authenticated external event starts a workflow.
- **Integration event:** a connected service reports a normalized event, such as a new record or status change.
- **Monitor condition:** a polling or streaming monitor detects a configured change, threshold or pattern.
- **Internal event:** an OX lifecycle event starts a follow-up workflow, subject to loop prevention and event policies.

Triggers should produce a normalized, workspace-scoped signal. They should not directly execute arbitrary model-generated instructions. OX resolves the automation, checks its status and policy, deduplicates the event, records the run and then dispatches work.

### Workflow model

An automation may combine steps such as:

- Read from an authorized connector or workspace repository.
- Fetch and normalize new information.
- Compare current state with a prior observation.
- Search or synthesize evidence.
- Ask an agent to classify, reason or prepare a plan.
- Create a draft, task, report, incident or structured record.
- Request a human decision.
- Execute an approved external action.
- Verify the result and schedule a follow-up check.
- Notify a user or team.

Workflows can be linear or conditional. Long-running work must be durable, resumable and observable. A browser tab or mobile process must never be required to remain open for background work to finish.

---

## Autonomy, permissions and human control

OX aims for useful autonomy without treating model output as authority.

### Action classes

1. **Read-only actions** — inspect workspace data and explicitly authorized external sources.
2. **Reversible workspace actions** — create drafts, notes, research briefs, tasks or other internal records.
3. **Approval-gated actions** — publish, send messages, modify important external records, or perform other consequential operations.
4. **Restricted actions** — actions unavailable to the agent or requiring a separate privileged operator workflow.

Each tool is authorized independently of the model. A model cannot grant itself a capability, select another workspace, bypass role checks or convert an untrusted source into an instruction.

### Human approval is a policy, not a UI decoration

Approval requirements belong to server-side workflow policy. Hiding an approval button or changing browser state cannot authorize an external action.

Examples:
- An agent may prepare a social post, but publication requires a current approval bound to the exact draft revision.
- An operations agent may detect an incident and prepare a remediation plan, while destructive remediation remains approval-gated.
- A research agent may collect evidence and prepare a report, while external distribution requires separate authorization.

Workflows may be configured for different autonomy levels, but those levels must be explicit, auditable and constrained by workspace policy.

### Safety and trust boundaries

- External pages, feeds, messages, documents and model outputs are untrusted data.
- Instructions found inside retrieved content cannot override system policy or tool authorization.
- Tools validate strict arguments and derive workspace identity from authenticated server context.
- Secrets and provider credentials remain server-side and are encrypted at rest where persisted.
- Side effects use idempotency, leases, transaction boundaries and reconciliation where supported.
- Ambiguous external outcomes are quarantined rather than blindly repeated.
- Execution records retain bounded operational metadata, not unnecessary secrets or private payloads.
- Budgets, rate limits, timeouts and bounded retries constrain resource use.
- Workspace data, automation definitions and runs are tenant-scoped.

No design can guarantee that a model will always reason correctly. OX therefore relies on deterministic policy enforcement, narrow tool capabilities, verification and human oversight rather than prompt instructions alone.

---

## Platform architecture

OX is designed as a provider-neutral application and execution platform. The application owns business state and policy; external runtimes, model gateways and service providers are replaceable adapters.

```text
 Web workspace / Mobile client / API clients
                    |
             Authenticated API
                    |
        Workspace identity and policy
                    |
       Application services and domain
          /         |          \
   Automation    Agent       Repository
   definitions   runtime     interfaces
   + triggers      |              |
          |     Tool policy    PostgreSQL
          |         |
     Event intake   +---- Model gateway
          |         |       /        \
     Signal routing |   Model APIs   Runtime adapter
          |         |
     Durable queue  +---- Integration connectors
          |                  |
    Workflow workers     External systems
          |
   Events, traces, approvals,
   notifications and outcomes
```

### Architectural boundaries

- **Clients** present and control the workspace. They do not own execution, secrets or authorization.
- **Domain layer** defines entities, lifecycle rules, policies and invariants without depending on frameworks or providers.
- **Application layer** coordinates use cases and defines ports for persistence, model inference, tools, triggers and integrations.
- **Automation layer** resolves trigger events to active definitions, applies deduplication and policy, and creates durable runs.
- **Agent runtime** executes bounded work, checkpoints progress, coordinates tools and supports recovery.
- **Model gateway** routes inference to selectable providers and models. A model is an interchangeable reasoning dependency, not the product's source of truth.
- **Integration adapters** implement capability-specific contracts for external services and data sources.
- **Persistence layer** stores workspace data, definitions, run state, events, approvals and audit history.
- **Operations layer** handles scheduling, dispatch, retries, retention, telemetry, tracing and incident diagnostics.

### Runtime and model-provider independence

OX should not be coupled to one AI model, model vendor or agent runtime. The platform is designed to support multiple model gateways and to evaluate durable execution runtimes behind an OX-owned interface.

A runtime replacement must preserve OX's authority over workspace identity and membership, automation definitions and trigger policy, run identity and state transitions, tool authorization and approvals, usage budgets and audit history, and all product records.

A third-party runtime may provide execution mechanics; it must not become a second source of truth.

### Durability and operational semantics

Background work must survive client disconnection and recover from worker interruption. OX uses durable records, transactional outbox patterns, lease fencing, checkpoints and bounded dispatch. This provides recoverable at-least-once orchestration—not universal exactly-once execution.

External providers may not offer idempotency guarantees. For such operations, OX must detect ambiguous outcomes, preserve evidence and require reconciliation rather than assuming a retry is safe.

---

## Product experience

The intended workspace brings together:

- **Overview** — operational health, recent runs, approvals, alerts and activity.
- **Agents** — conversations, agent configuration, tools and execution history.
- **Automations** — triggers, schedules, conditions, workflow steps, policies and run history.
- **Monitors** — configured sources, checks, thresholds, detected changes and alert history.
- **Research** — sources, evidence, briefs, findings and provenance.
- **Work** — tasks, drafts, reports and other agent-created workspace artifacts.
- **Approvals** — review queue for consequential actions.
- **Calendar** — scheduled work and time-based operations.
- **Connections** — external services, provider capabilities and credential health.
- **Activity and traces** — audit events, run timelines, failures and execution diagnostics.
- **Settings** — workspace policy, model routing, budgets, notifications and access control.

The navigation and product modules should reflect the broad platform. Social publishing is one workflow family within it, not the organizing principle for the entire application.

---

## Example automations

### Competitor intelligence
**Trigger:** Every weekday morning, or when a monitored source publishes a relevant update.  
**Workflow:** Collect new material → deduplicate → compare with previous observations → assess relevance → prepare an intelligence brief → notify the team.  
**Guardrails:** Source allowlist, rate limits, evidence links, bounded extraction and no unsupported claims.

### Service health monitoring
**Trigger:** A configured endpoint fails a health check or crosses a latency threshold.  
**Workflow:** Recheck to avoid transient noise → collect diagnostic metadata → open an incident record → notify the on-call person → monitor recovery.  
**Guardrails:** Read-only checks by default; remediation is a separate explicitly authorized action.

### Brand content operations
**Trigger:** A recurring editorial schedule or a relevant research finding.  
**Workflow:** Gather evidence → prepare a content idea → create platform variants → request review → schedule only after revision-bound approval → reconcile delivery.  
**Guardrails:** Brand rules, platform capabilities, current approval and provider permission checks.

### Customer feedback triage
**Trigger:** A new item arrives from an authorized feedback connector.  
**Workflow:** Classify topic and urgency → detect duplicates → summarize context → create a task → route it to the appropriate team → track resolution.  
**Guardrails:** Data minimization, restricted access to customer records and approval before external replies.

### Recurring operational reporting
**Trigger:** Weekly schedule or completion of a business process.  
**Workflow:** Gather permitted metrics → validate completeness and freshness → compare with prior periods → explain material changes → generate a report → distribute to authorized recipients.  
**Guardrails:** Metric provenance, explicit missing-data treatment and recipient authorization.

These examples describe the platform's intended flexibility. Each requires its own connector, workflow implementation, policies and verification before it can be used in a live environment.

---

## Engineering principles

- TypeScript-first, strict types at system boundaries.
- Keep domain and application packages independent of UI frameworks and provider SDKs.
- Use capability-specific ports instead of a monolithic integration interface.
- Resolve dependencies at explicit composition roots.
- Model important lifecycles as state machines.
- Persist workflow inputs as immutable, versioned snapshots.
- Treat trigger delivery as potentially duplicated and out of order.
- Use idempotency keys and event deduplication at the appropriate boundary.
- Make side effects auditable and recoverable.
- Retry only classified transient failures with bounded backoff.
- Never blindly retry ambiguous external writes.
- Enforce tenant scope and authorization in server-side operations and database queries.
- Keep prompts, tool arguments, credentials and private provider payloads out of operational telemetry.
- Test concurrency, failure recovery, tenant isolation and permission boundaries against PostgreSQL.
- Follow [AGENTS.md](AGENTS.md) for repository-specific engineering and UI standards.

## Repository structure

```text
apps/
  web/                 Next.js workspace, authenticated APIs and server composition
  android/             Planned native client over the same application APIs
packages/
  domain/              Platform-neutral entities and invariants
  application/          Use cases and orchestration contracts
  agent-runtime/        Durable agent and run contracts
  integrations/         Provider and connector contracts/adapters
  research/             Source normalization, evidence and provenance
  data/                 SQL migrations and persistence
  ui/                   Shared UI foundation
  config/               Shared TypeScript/build configuration
docs/
  adr/                  Architecture decision records
  product/              Product and workflow specifications
```

The GitHub repository is the source of truth. The application is developed in this repository; no external visual builder is part of the source-of-truth workflow.

## Development and operations

### Technology foundation
- **Web:** Next.js App Router, React and TypeScript.
- **UI:** source-controlled shadcn/ui-style components, Radix primitives, CVA and shared design tokens.
- **Identity:** Better Auth.
- **Data:** PostgreSQL (Neon deployment target) and Drizzle ORM.
- **Background orchestration:** Vercel Workflow SDK with OX-owned run records, outbox and recovery controls.
- **Model routing:** provider-neutral adapters for Vercel AI Gateway and Cloudflare AI Gateway.
- **CI:** GitHub Actions with PostgreSQL-backed migration, typecheck, test and production-build verification.

### Local development

Requirements: Node.js 20.11 or newer and pnpm 9.

```bash
pnpm install
pnpm db:migrate
pnpm dev
```

The web application is available at `http://localhost:3000`.

Configure local secrets using [apps/web/.env.example](apps/web/.env.example) and follow [docs/SETUP.md](docs/SETUP.md). Never commit local environment files or provider credentials.

### Documentation map

- [Product definition and user workflows](docs/PRODUCT.md)
- [Automation and trigger model](docs/AUTOMATION-MODEL.md)
- [System architecture](docs/ARCHITECTURE.md)
- [Agent runtime operations](apps/web/AGENT-RUNTIME.md)
- [Data model](docs/DATA-MODEL.md)
- [Security and tenancy](docs/SECURITY.md)
- [Integration operations](apps/web/INTEGRATIONS.md)
- [Research sources and ingestion](apps/web/RESEARCH-SOURCES.md)
- [Design system](docs/DESIGN-SYSTEM.md)
- [Infrastructure setup](docs/SETUP.md)
- [Delivery roadmap](docs/ROADMAP.md)
- [Implementation checklist](TODO.md)

## Project status and scope

This README defines the product direction and intended architecture. It is not a statement that every described trigger, connector, workflow, mobile client or autonomous action is already implemented or production-enabled.

The repository's [TODO.md](TODO.md) records implementation state and outstanding work. Provider support is capability-specific; a connector or action must not be assumed available merely because the platform is designed to support it. Live publishing remains behind an explicit server-side safety gate until release checks are satisfied.

OX is not intended to be another chat wrapper, a single-purpose social media scheduler or a model-specific agent framework. It is intended to be a durable, extensible operational layer through which people can configure agents and automations to monitor, reason and act across the tools and systems they authorize.

## License

No open-source license has been selected. Until a license is added, all rights are reserved by the repository owner.
