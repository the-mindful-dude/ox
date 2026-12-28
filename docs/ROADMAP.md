# OX product and platform roadmap

OX v1 is a chat-first agent and researcher built on durable agentic operations capabilities. The roadmap prioritizes the user experience and the shared capabilities that make it work; it does not treat every backend subsystem as a separate product destination.

This document describes the intended product progression. The repository's [TODO.md](../TODO.md) is the implementation checklist and remains authoritative for what is actually complete.

## Product north star

A user should be able to describe an outcome in conversation. OX should resolve authorized context, investigate or execute bounded work, communicate truthful progress, render a useful artifact, request approval when needed, verify outcomes and retain a durable record.

The platform should support a range of operational domains—social and brand operations, research and intelligence, service monitoring, customer/community workflows, knowledge operations and internal coordination—using the same underlying trigger, run, tool, connector, policy and audit model.

## Platform foundations

### 1. Identity, tenancy and policy
- Workspace ownership, membership, roles and tenant isolation.
- Versioned automation ownership and access control.
- Connector grants, capability policies and server-side action authorization.
- Workspace budgets, rate limits and operational kill switches.

### 2. Signals, triggers and monitors
- Manual, schedule, webhook, integration, monitor-condition and internal-event triggers.
- Normalized, versioned signal envelopes with provenance and deduplication.
- Durable event intake and transactional run creation.
- Monitor cursors/baselines, change detection, thresholds, hysteresis and quiet periods.
- Causation/correlation tracking and event-loop protection.

### 3. Durable agent execution
- Provider-neutral model routing and runtime interfaces.
- Bounded tool registry with strict schemas and independent authorization.
- Durable run state, event history, checkpointing, lease fencing and cancellation.
- Classified retries for safe operations; explicit handling for uncertain external effects.
- Trace inspection, operational telemetry, retention and incident diagnostics.

### 4. Connectors and action catalog
- Capability-specific adapters for research sources, social networks, operational systems and collaboration tools.
- Typed read and write actions with idempotency, timeout and retry contracts.
- Credential lifecycle, scoped permissions and health diagnostics.
- Connector-specific provenance and data-retention rules.

### 5. Workflow and autonomy controls
- Versioned workflow definitions and immutable run snapshots.
- Linear and conditional step execution.
- Observe, prepare, execute-approved, bounded-autonomous and restricted modes.
- Approval gates bound to exact action inputs or artifact revisions.
- Verification steps, compensation where safe, and operator reconciliation.

### 6. Workspace experience
- Overview of health, active work, alerts and approvals.
- Agent configuration, conversations and tool permissions.
- Automation builder, trigger/monitor catalog and reusable templates.
- Research/evidence, work artifacts and domain-specific modules.
- Unified run history, audit activity, traces and notification preferences.

## Solution-area progression

These are solution templates built on shared platform primitives, not separate products with duplicated runtimes.

| Solution area | Example workflows |
|---|---|
| Social and brand operations | Monitor topics, research trends, prepare content, review, schedule and publish. |
| Research and intelligence | Monitor publications and competitors, detect changes, synthesize evidence and brief teams. |
| IT and business operations | Check service health, detect anomalies, create incidents, notify owners and verify recovery. |
| Customer and community operations | Classify feedback, deduplicate issues, route tasks and prepare responses. |
| Knowledge operations | Ingest approved documents, summarize changes, organize records and surface relevant context. |
| Internal productivity | Produce recurring reports, coordinate handoffs, remind owners and track follow-up tasks. |

Each template requires its own verified connectors, schemas, action policies and domain-specific tests.

## Delivery sequence

### Stage A — Reliable execution core
Complete the foundations for identity, persistence, workspace policy, model routing, tool execution, durable runs, checkpoints, lease fencing, usage budgets, traceability and safe publishing/reconciliation.

### Stage B — Automation control plane
Introduce versioned automation definitions, trigger subscriptions, signal envelopes, immutable workflow snapshots, run deduplication and transactional event intake.

### Stage C — Trigger and monitor adapters
Add schedule definitions, signed webhooks, integration events and stateful monitors. Implement cursor management, baselines, change detection, quiet periods and missed-run semantics.

### Stage D — Workflow and action system
Build a typed action catalog, conditional workflow execution, approval gates, bounded autonomy policies, verification steps and event-loop protection.

### Stage E — Operator and builder experience
Provide a visual automation builder, reusable templates, monitor dashboards, execution timelines, dead-letter controls, replay/recovery tools and workspace-level kill switches.

### Stage F — Connector ecosystem
Expand connector coverage based on user value and verified provider capabilities. Prioritize a small set of high-quality connectors over a large list of shallow integrations.

### Stage G — Mobile and team operations
Add the native Android client, push delivery, team workspaces, invitations, assignment, escalation and shared operational controls.

## Quality gates

Every stage must satisfy the relevant gates:

- Workspace and tenant isolation tests.
- Authentication, authorization and approval-bypass tests.
- Schema validation and bounded payload tests.
- Duplicate, replay and out-of-order trigger tests.
- Concurrent claim, stale lease and worker interruption tests.
- Idempotency and ambiguous external-write reconciliation tests.
- Prompt-injection and untrusted-source tests.
- Budget, rate-limit, retention and secret-redaction tests.
- PostgreSQL migration, typecheck, unit, integration and production-build verification.
- Deployed verification before a capability is described as production-ready.

## Product constraints

- A model is a replaceable reasoning dependency, not the source of truth.
- A third-party agent runtime must not own OX business state or bypass OX authorization.
- External source content is untrusted data.
- Consequential actions require explicit policy and, where configured, human approval.
- At-least-once orchestration is not exactly-once side-effect execution.
- Unknown provider behavior must be treated conservatively.
- No connector or trigger should be advertised as available before implementation and verification.


## OX v1 — Chat-first agent experience

The v1 product direction is conversation-first. The user describes an outcome in chat; OX selects authorized context and capabilities, performs bounded research or work, and returns structured artifacts. The composer plus menu exposes optional resources and configuration. The authenticated workspace retains a minimal tab layout, proposed as Chat, Work and Automations. Existing domain capabilities are reorganized contextually rather than deleted.

The v1 delivery sequence and issue links are maintained in [TODO.md](../TODO.md). Detailed interaction contracts are in [CHAT-EXPERIENCE.md](CHAT-EXPERIENCE.md) and [RICH-RESPONSES-AND-RESEARCH.md](RICH-RESPONSES-AND-RESEARCH.md).

### Product delivery principles

- Make chat the default authenticated entry and keep the composer anchored at the bottom of the initial/chat experience.
- Transition first submission into a durable conversation without duplicate messages or runs.
- Keep the plus menu as the contextual resource/configuration launcher.
- Keep primary tabs minimal; represent research, content, approvals and other records as contextual work.
- Render truthful background activity from real execution events.
- Introduce a versioned typed renderer for rich artifacts and responsive spatial composition.
- Make research an autonomous, evidence-grounded conversational workflow; do not require manual brief/evidence record creation.
- Share typed capability contracts across agent and automation execution.
- Preserve the existing landing page visual design; update product messaging only.
- Enforce modular frontend/application boundaries throughout implementation.

### v1 does not mean unrestricted autonomy

The agent may plan and choose authorized tools, but the model is not an authority. Workspace policy, connector grants, action classification, budgets, approval requirements, idempotency, audit and external-effect reconciliation remain server-enforced. Live research, rendering types and integrations are advertised only after implementation and verification.


## Stage H — Public API and external capability access

Expose OX through a versioned public API so external tools, software, agents and future clients can use the same capabilities as first-party clients. Start with authenticated conversations, prompt submission, durable run lifecycle, capability discovery and artifact retrieval. Add reliable event/webhook delivery, OpenAPI documentation and practical integration examples.

Scale through stateless API instances, durable asynchronous execution, explicit per-principal/workspace budgets, idempotent operations and observable queues. Maintain a single application and policy layer across all clients. Defer microservice decomposition until measured workload or operational constraints justify it. The API MVP is tracked in [issue #73](https://github.com/the-mindful-dude/ox/issues/73); public service guarantees remain gated on security and capacity readiness.
