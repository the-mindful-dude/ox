# Product requirements

## Product definition

OX is a multi-tenant **agentic operations platform** for configuring, executing and supervising AI-assisted work across a person's or team's operational systems.

OX connects triggers, monitors, workspace context, reasoning, tools and integrations into durable workflows. Work may begin manually, on a schedule, from a verified webhook or integration event, or when a monitored condition changes. An agent can investigate, classify, summarize, prepare artifacts, coordinate tasks and execute explicitly authorized actions in the background. Runs are durable, observable, auditable and constrained by workspace policy.

Social media management and research are first-class solution areas, not the platform's identity or limit. The same execution model is intended to support competitive intelligence, service and data monitoring, customer-feedback triage, recurring reporting, knowledge operations, internal coordination and other domain-specific workflows.

OX is not an unrestricted autonomous agent or a generic chat wrapper. Models can reason and propose actions, but server-side capabilities and policies determine what can actually be read or changed. Consequential external actions can require human approval bound to the exact target and action/artifact version. OX remains authoritative for identity, tenancy, run state, policy, approvals, audit and business records.

## Users and jobs to be done

- **Creator or brand operator:** maintain a consistent presence, research topics, prepare content and coordinate reviewed publishing.
- **Researcher or strategist:** monitor selected sources, identify material changes, preserve evidence and produce recurring intelligence briefs.
- **Operations owner:** watch service, process or business signals; detect exceptions; create incidents or tasks; and coordinate follow-up.
- **Customer or community team:** triage incoming feedback, identify themes, route work and prepare responses for review.
- **Product or engineering team:** monitor releases, repositories, issues, documentation or service events and coordinate repeatable workflows through approved connectors.
- **Team lead:** automate recurring reports and administrative handoffs while retaining visibility, approvals and accountability.

A single workspace may use multiple agents and automation definitions for different jobs. These workflows share the same trigger, run, tool, policy and audit model.

## Automation and trigger model

Automations define the relationship between a trigger, an immutable workflow version, its permitted resources/actions and its outcome policy. The trigger model is intended to include manual requests, schedules, signed webhooks, integration events, monitor conditions and internal domain events.

Monitors are long-running observers that maintain cursors or baselines and emit normalized signals only when configured conditions are met. They should not invoke an agent on every successful poll.

A normalized signal is validated, scoped to a workspace, deduplicated and persisted before it can create a durable run. Run snapshots preserve the automation version and policy used at dispatch time. See [AUTOMATION-MODEL.md](AUTOMATION-MODEL.md) for the domain model, execution pipeline, event-loop controls and delivery semantics.

## Solution areas

The platform should support multiple solution areas through reusable primitives:

- **Social and brand operations:** editorial research, content production, approvals and publishing.
- **Research and intelligence:** source monitoring, change detection, evidence synthesis and brief generation.
- **IT and business operations:** health checks, threshold monitoring, incident creation, escalation and recovery verification.
- **Customer and community operations:** feedback classification, issue routing, duplicate detection and response preparation.
- **Knowledge operations:** document intake, summaries, knowledge organization and recurring updates.
- **Internal productivity:** scheduled reports, task coordination, reminders, handoffs and workflow orchestration.

These are product use cases. Each requires its own connector, capability contract, implementation and release verification. The platform's extensibility must not be presented as proof that every integration is currently available.

## Primary workflows

### 1. Onboard a workspace
1. Create an account and workspace.
2. Create or import a brand profile.
3. Define niche, audience, voice, content pillars, exclusions and goals.
4. Add research sources and optional user/account scopes.
5. Connect social accounts through provider OAuth.
6. Review the permissions requested by each provider.

### 2. Research and discover
1. User creates a research brief or recurring research routine.
2. OX reads only enabled sources and scopes.
3. Each finding records source URL, source identity, publication time, retrieval time and extracted claims.
4. OX groups related findings and ranks them by relevance, recency and evidence quality.
5. User can save a brief, dismiss a topic or ask OX to prepare content from it.

### 3. Generate content
1. User selects a brand, idea/research brief and destination platforms.
2. OX creates a separate variant for each platform, respecting format and length constraints.
3. Draft metadata retains source references, generation inputs, brand profile version and model/provider.
4. User can edit, regenerate a variant or reject the entire proposal.

### 4. Review and publish
1. Draft enters `needs_review`.
2. Reviewer sees text, platform preview, target account, source evidence and scheduled time.
3. Reviewer explicitly approves or rejects.
4. Only an approved draft can be scheduled for publishing.
5. The publishing worker rechecks approval, account ownership, provider permissions and idempotency immediately before the external API call.
6. Result is recorded as published, failed or retryable; no silent success state.

### 5. Run in the background
- Schedules support one-time and recurring runs.
- Each run has a durable state, execution history, retries and cancellation.
- Timezone is stored as an IANA identifier.
- Missed or delayed work is visible; no hidden catch-up publishing.
- The agent can prepare work while the user is away, but cannot bypass approval.

## Content lifecycle

`idea → research (optional) → draft → needs_review → approved → scheduled → publishing → published`

Alternative terminal/intermediate states: `rejected`, `revision_requested`, `failed`, `cancelled`, `expired`.

Approval is an immutable event. Editing an approved draft invalidates its approval and returns it to review.

## MVP scope

### Included
- Authentication and workspace boundary.
- Editable brand profile.
- Mock social accounts and research sources behind provider ports.
- Content studio with platform-specific adaptation.
- Approval inbox and auditable status transitions.
- Calendar and simulated publishing status.
- Agent conversation and recurring research/content task foundations.
- Unified demo dashboard with clearly labelled illustrative metrics.

### Excluded until provider verification
- Real OAuth connection and token refresh for all providers.
- Real post publishing across all networks.
- Guaranteed live analytics and historical activity imports.
- Autonomous publishing.
- Billing, organization SSO and advanced team role management.

## Success criteria

- A new user can define a brand and configure sources without developer help.
- One idea produces meaningfully different platform variants.
- A research brief shows verifiable sources.
- A user can approve, reject, edit and schedule a draft.
- A background run survives browser closure and can be inspected later.
- No cross-workspace reads or writes are possible.
- No external publication occurs without an approval record.
