# OX product and platform roadmap

OX is an agentic operations platform. The roadmap is organized around platform capabilities that enable many solution areas, rather than a sequence of social-media-only features.

This document describes the intended product progression. The repository's [TODO.md](../TODO.md) is the implementation checklist and remains authoritative for what is actually complete.

## Product north star

A person or team should be able to configure OX to observe selected systems, detect meaningful signals, investigate with the right context, execute bounded workflows, request approval when needed, verify outcomes and report what happened.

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
