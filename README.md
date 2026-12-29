<h1 align="center">OX</h1>

<p align="center">
  <strong>A capable agent for research, creation and work that keeps moving.</strong>
</p>

<p align="center">
  OX is a chat-first agent and researcher. Describe what you need; OX investigates, works with authorized resources, creates rich artifacts and continues permitted work in the background. A minimal workspace keeps conversations, outcomes and automations connected.
</p>

<p align="center">
  <a href="docs/PRODUCT.md"><img src="docs/assets/readme/buttons/product.svg" alt="Product overview" width="220"></a>
  <a href="docs/ARCHITECTURE.md"><img src="docs/assets/readme/buttons/architecture.svg" alt="Architecture" width="220"></a>
  <a href="docs/AUTOMATION-MODEL.md"><img src="docs/assets/readme/buttons/automations.svg" alt="Automation model" width="220"></a>
  <a href="docs/SECURITY.md"><img src="docs/assets/readme/buttons/security.svg" alt="Security and control" width="220"></a>
</p>

<p align="center">
  <img src="docs/assets/readme/operating-model.svg" alt="OX connects operational signals to policy-governed agent execution, then exposes evidence, decisions and run history for human oversight." width="100%">
</p>

## What OX is

OX is a **chat-first agent and researcher**. The conversation is the primary interface: describe an outcome, and OX determines the appropriate context, plan and authorized capabilities, performs the work, and presents a useful result.

OX is not limited to text responses. Depending on the task and implemented renderers, it can produce evidence panels, reports, tables, charts, diagrams, timelines, maps, media collections, code and interactive artifacts. Long-running work can continue in the background, with progress and outcomes tied to a durable conversation and execution record.

Users should not have to navigate separate modules to assemble ordinary work. A minimal tab layout keeps Chat, Work and Automations close at hand. The composer plus menu provides contextual access to files, research resources, integrations, capabilities and agent preferences.

The platform keeps important boundaries explicit:

- **People define intent.** Users describe outcomes in natural language and can provide additional context when needed.
- **OX plans and investigates.** The agent retrieves authorized context, evaluates evidence and selects permitted capabilities.
- **Capabilities perform bounded work.** Typed tools and integrations expose specific operations; deterministic work does not require an LLM.
- **Policies govern actions.** Server-side permissions, approval rules, budgets and idempotency determine what may happen.
- **OX presents and retains results.** Conversations, evidence, artifacts, approvals, execution events and outcomes remain linked and inspectable.

OX is designed to be proactive without pretending to be unrestricted. It must be truthful about source access, research evidence, execution progress and which capabilities are actually available.

## What OX can do

OX is a horizontal platform. Different teams can configure different agents and automations without turning each use case into a separate product.

### Research and competitive intelligence

<img src="docs/assets/readme/research-evidence.svg" alt="Research sources are retained with provenance, assessed against claims and organized into support, contradiction and contextual findings." width="100%">

Ask OX to investigate a question, compare sources, trace claims, identify contradictions and produce an evidence-linked report. Configured publications, websites and feeds can provide ongoing context. Research should be initiated and directed through chat; internal evidence records are managed automatically. Findings can distinguish supporting, contradicting and contextual material while keeping source limitations visible.

Useful for market intelligence, competitor monitoring, technology research, recurring briefings and topic discovery.

### Service operations and incident response

<img src="docs/assets/readme/monitoring-incidents.svg" alt="Service topology and health checks lead to detection, rechecking, escalation and verified recovery." width="100%">

Watch configured endpoints and operational signals. Detect threshold breaches, stale information or persistent failures, gather diagnostic context, create incident records and notify responsible people. Follow-up checks make recovery visible instead of treating a notification as resolution.

Useful for service health, endpoint monitoring, operational alerts, incident coordination and SLO workflows.

### Brand, editorial and social operations

<img src="docs/assets/readme/editorial-operations.svg" alt="Brand context and research evidence inform platform-specific content drafts that pass through revision-bound human approval." width="100%">

Ask OX to research a topic, develop platform-aware content using configured brand context, attach supporting evidence and prepare revisions for review. Supported publishing remains governed by provider permissions and approval policy.

Useful for editorial planning, brand communications, content research, campaign coordination and reviewed social publishing.

### Background automations and event response

<img src="docs/assets/readme/automation-triggers.svg" alt="Manual requests, schedules, webhooks, monitor conditions and internal events become normalized signals and version-pinned durable runs." width="100%">

Most work begins as a conversation, while configured automations can also start from schedules, signed webhooks, supported integration events, monitor conditions or internal events. OX records durable runs and keeps their outcomes connected to the relevant conversation or artifact.

Useful for recurring reports, change detection, follow-up tasks, workflow handoffs and event-driven coordination.

### Governed agent work

<img src="docs/assets/readme/governed-autonomy.svg" alt="Agent capabilities are separated into read, prepare and external action classes, with consequential actions requiring server-validated human approval." width="100%">

Give OX useful context and narrowly scoped capabilities without treating model output as authority. The agent chooses among permitted tools based on the task; the composer plus menu lets users inspect and configure available resources. Read access, internal preparation and external side effects are distinct action classes. Where approval is required, the decision is tied to the exact artifact revision and checked again when the action is attempted.

Useful for research assistance, draft preparation, triage, internal record creation and supervised operational tasks.

## How the platform fits together

<img src="docs/assets/readme/platform-architecture.svg" alt="OX separates the control plane that defines policy, the execution plane that performs durable work, and the operations plane that provides audit, tracing and recovery." width="100%">

OX separates three responsibilities:

| Plane | Responsibility |
|---|---|
| **Control** | Workspace identity, access, automation versions, connector grants, tool policy, budgets and approval requirements. |
| **Execution** | Trigger intake, signal normalization, durable run creation, agent execution, model calls and capability-scoped tools. |
| **Operations** | Run history, audit events, traces, notifications, retries, recovery and operator controls. |

The control plane defines what may happen. The execution plane performs the work. The operations plane makes that work understandable and recoverable.

### The operating model

| Building block | What it does |
|---|---|
| **Workspace** | Defines the ownership, membership, context and data boundary for a person or team. |
| **Agent** | Applies bounded reasoning to a task using configured context and permitted tools. |
| **Automation** | Defines the trigger, workflow version, policy and outcome handling for recurring or event-driven work. |
| **Monitor** | Observes a configured source or condition and emits a signal when something relevant changes. |
| **Trigger** | Starts work manually, on a schedule, from a webhook, an event or a monitor condition. |
| **Run** | Records one durable execution, including state, attempts, events and traceability. |
| **Tool and connector** | Exposes a narrowly defined capability or an integration with an external system. |
| **Approval** | Records a human decision before a consequential action proceeds. |

## Built around control, not blind autonomy

OX is designed to keep useful automation and human accountability in the same system.

**Observe.** Read only from workspace data and external sources that have been explicitly configured and authorized.

**Prepare.** Create research briefs, drafts, reports and internal records within the permissions of the current workspace.

**Request a decision.** Route consequential or externally visible work through an explicit review step. Approval is associated with the exact revision, not a vague indication that something was approved in the past.

**Act within policy.** Recheck workspace access, provider capability, approval and idempotency at the server boundary before a permitted side effect.

**Verify.** Record the result, preserve relevant evidence and make incomplete or ambiguous outcomes visible.

External pages, feeds, documents and model responses are treated as untrusted data. Instructions inside retrieved content cannot grant permissions or override workspace policy. OX does not promise universal exactly-once execution: external providers have different guarantees, so uncertain outcomes must be reconciled rather than blindly repeated.

## Current capabilities and boundaries

OX is an actively developed platform. The distinction between implemented foundations and broader product direction matters.

| Area | Current foundation |
|---|---|
| **Workspaces and identity** | Better Auth sessions, personal and team workspaces, membership roles, workspace switching and scoped operations. |
| **Agent execution** | Persisted conversations, background runs, checkpoints, cancellation requests, run events and trace inspection. |
| **Model routing** | Workspace-level provider and model selection through Vercel AI Gateway and Cloudflare AI Gateway adapters. |
| **Agent tools** | A bounded tool surface for searching saved evidence and creating internal research briefs or content drafts. |
| **Research** | RSS/Atom and website ingestion, provenance, deduplication, saved evidence, relevance ranking and model-assisted analysis with citation checks. |
| **Automations** | Workspace-scoped definitions, version snapshots, manual and scheduled execution, signed webhook intake, GitHub repository webhook intake, internal events and monitor-generated signals. |
| **Monitoring** | HTTP and keyword-based monitoring foundations, incident records, service ownership and operational alerting components. |
| **Content workflow** | Brand profiles, social account registry, content drafts, immutable revisions and review/approval records. |
| **Operations** | Durable dispatch records, outbox reconciliation, run budgets, rate limits, audit events and structured traces. |

Some platform capabilities are intentionally constrained. The current automation worker cadence is daily in the Vercel Hobby-compatible configuration, so it does not provide minute-level schedule guarantees. Provider installation and subscription management vary by integration. Agent write capabilities remain limited to reviewed internal operations. External publishing and other consequential writes remain behind release and safety gates.

The use cases described above show what the platform is designed to support. They should not be read as a claim that every connector, action, trigger or workflow is already available or production-enabled.

## Architecture and product principles

- **Workspace-owned context:** identity, membership, records and background work are scoped to the authenticated workspace.
- **Durable execution:** client sessions are not responsible for keeping background work alive.
- **Provider independence:** model gateways, execution infrastructure and external integrations sit behind replaceable boundaries.
- **Narrow capabilities:** tools expose explicit operations instead of unrestricted access to databases, credentials or external systems.
- **Evidence provenance:** research retains source identity, retrieval context and limitations.
- **Revision-bound approval:** editing an approved artifact invalidates the earlier decision.
- **Recoverable side effects:** idempotency, leases, checkpoints and reconciliation are used where the underlying provider supports them.
- **Inspectable operations:** runs, events, traces and outcomes remain available for review.

## Explore the project

- [Product definition and workflows](docs/PRODUCT.md)
- [Chat-first experience](docs/CHAT-EXPERIENCE.md)
- [Rich responses and conversational research](docs/RICH-RESPONSES-AND-RESEARCH.md)
- [System architecture](docs/ARCHITECTURE.md)
- [Automation and trigger model](docs/AUTOMATION-MODEL.md)
- [Agent runtime model](docs/AGENT-RUNTIME.md)
- [Security and workspace isolation](docs/SECURITY.md)
- [Integration boundaries](docs/INTEGRATIONS.md)
- [Research sources and evidence](apps/web/RESEARCH-SOURCES.md)
- [Monitoring and incident operations](docs/ADVANCED-MONITORING.md)

## Project status

OX is under active development. The current repository contains working foundations across identity, workspaces, persisted conversations, agent execution, research ingestion, automation, monitoring and content review. The chat-first entry, premium composer, minimal navigation, ambient activity presentation and rich spatial response system described by OX v1 remain planned work. Some integrations and external actions remain restricted or require deployment-level verification before they can be treated as production capabilities.

OX is being shaped into a coherent agent experience: one conversation where people delegate work, OX investigates and creates useful outputs, and the user can understand and control what happens next.

## License

No open-source license has been selected. Until a license is added, all rights are reserved by the repository owner.


## OX as a capability platform

OX is intended to be accessible beyond its own interface. A versioned public API will allow external tools, software, agents and future clients to use OX's authorized capabilities while sharing the same conversations, durable runs, artifacts, policy enforcement and audit model. The API is a planned MVP, not a claim that public API access is currently available. See [the public API delivery issue](https://github.com/the-mindful-dude/ox/issues/73).
