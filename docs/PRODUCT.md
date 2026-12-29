# OX v1 product definition

## Product identity

OX is a **chat-first agent and researcher** that can investigate questions, work with connected resources, create rich artifacts and coordinate permitted work in the background.

The conversation is the primary interface. A user describes an outcome; OX determines the appropriate plan, context and authorized capabilities, carries out the work, and presents the result in a form suited to the task. Users should not have to navigate separate research, content, source or operations modules to manually assemble ordinary work.

OX is more than a text chatbot. Its responses may include structured reports, evidence panels, tables, charts, diagrams, timelines, maps, media collections, code and interactive artifacts. A response can compose these elements spatially around the conversation when the renderer supports the requested layout.

OX is also more than a chat transcript. Long-running research and workflows persist beyond the browser session, expose truthful progress, can be resumed and leave an inspectable record.

## Product principles

1. **Conversation first.** Chat is the default authenticated experience. The first screen is intentionally quiet and centers on a premium prompt composer anchored near the bottom of the viewport.
2. **Intent over navigation.** Users ask for outcomes. OX chooses authorized capabilities; users do not need to manually create internal records or select a module for every task.
3. **Context when needed.** The composer plus menu exposes attachments, research context, connected integrations, available capabilities and agent preferences without filling the main interface with configuration.
4. **Minimal navigation.** Retain tabs, but keep only a few meaningful destinations. The proposed v1 structure is Chat, Work and Automations. Domain-specific records appear as contextual views and artifacts, not a long list of primary tabs.
5. **Rich, adaptive results.** OX selects the most useful representation for the answer. Spatial placement and scale are semantic layout hints interpreted responsively, never untrusted arbitrary coordinates or executable UI.
6. **Visible, truthful work.** Background activity is represented through subtle ambient cards driven by real execution events. OX never invents research steps, source access, progress or completion.
7. **Evidence before confidence.** Research claims retain provenance, citations, dates and limitations. Conflicting evidence and uncertainty are made visible.
8. **Governed autonomy.** Model output is not authority. Server-side policy, workspace permissions, connector grants, budgets and approval rules govern every operation.
9. **Durable continuity.** Conversations, runs, artifacts, evidence, approvals and outcomes remain linked and recoverable after navigation or browser closure.
10. **Focused engineering.** Presentation, state orchestration, application logic, domain rules, persistence and provider adapters remain separate modules.

## Primary authenticated experience

### Entry state

- The user lands in a quiet OX entry state, not a dashboard of metrics and unrelated cards.
- The prompt composer is the dominant element and sits at the bottom of the available screen.
- A restrained welcome or contextual prompt may explain what OX can help with, but must not compete with the composer.
- The composer includes a plus button for optional resources and configuration.
- The first submitted message creates or resumes a durable conversation/run and transitions smoothly into the chat route without losing or duplicating the message.

### Chat state

- The conversation is the main visual hierarchy.
- The composer remains available at the bottom.
- The header is compact and avoids workspace chrome that does not help the current task.
- Conversation history is available through a compact, discoverable control.
- Research, generated artifacts, approvals, sources and automation details open contextually and retain a return path to the originating conversation.
- Active runs survive route changes and reloads.

### Composer plus menu

The plus menu is the contextual entry point for:
- File and media attachments.
- Research context and source selection.
- Connected integrations and accounts.
- Available capabilities/tools and their permission descriptions.
- Agent/model preferences and operating instructions.
- Autonomy and approval preferences for users authorized to manage them.

The plus menu must be organized into clear groups and reflect actual availability. It is not a place to expose unsupported integrations as if they were connected. Deeper account/security settings may open a dedicated settings surface while preserving conversation context.

### Minimal tabs

The proposed primary tabs are:
- **Chat:** conversations and active agent work; default.
- **Work:** research reports, generated artifacts, drafts, approvals and delivered outcomes.
- **Automations:** recurring/event-driven operations, monitors and execution history.

The final route map must preserve all existing capabilities and data. Research, Sources, Content, Approvals, Calendar, Delivery, Incidents and Connections become contextual views, filters or detail surfaces rather than separate primary destinations. The exact route mapping is an implementation deliverable.

## How OX works

1. **Understand intent.** Interpret the desired outcome, constraints, scope and expected deliverable. Ask a concise clarification only when a missing detail materially changes the work.
2. **Resolve context.** Retrieve relevant conversation history, workspace knowledge, permitted sources, connected integrations and user preferences.
3. **Plan.** Select a bounded plan and the minimum necessary capabilities. Use deterministic operations for deterministic work; use model reasoning where interpretation is required.
4. **Investigate or execute.** Retrieve information, compare evidence, call authorized tools and create intermediate artifacts.
5. **Communicate progress.** Emit truthful operation events that the chat can display as ambient activity. Do not invent steps when event detail is unavailable.
6. **Present results.** Render the result as readable prose and typed artifacts appropriate to the task.
7. **Request decisions.** Pause for approval when policy requires it, with the exact action, target and artifact revision visible.
8. **Verify and retain.** Verify supported outcomes, persist evidence and artifacts, and link them to the conversation and run.

## Research as a first-class behavior

Research is initiated and directed through conversation. The user should not have to create a research brief or manage evidence records manually.

For a research request, OX should:
- Determine the research question, scope, recency and deliverable.
- Build a bounded research plan.
- Search only sources and services that are actually available and authorized.
- Retrieve source material and preserve source identity, URL, publication time and retrieval time where available.
- Extract claims and connect claims to supporting evidence.
- Compare independent sources, identify contradictions and surface gaps.
- Iterate within explicit source, time, token and request budgets.
- Produce an evidence-linked report in the conversation.
- Persist the underlying research records and artifacts automatically.
- Support follow-up investigation and continuation after browser closure.

The system must distinguish live web discovery, configured RSS/site monitoring and search over previously saved evidence. These are different capabilities and must not be conflated.

## Rich response and spatial presentation

OX uses a versioned, typed response-block contract and an allowlisted renderer registry. Supported blocks may include prose, citations, source/evidence panels, tables, charts, timelines, diagrams, maps, media, code and interactive controls.

A response may request semantic placement such as center, top, bottom or left, plus size/emphasis and grouping hints. The client interprets these hints against available space and viewport class. It must never trust arbitrary HTML, CSS, JavaScript, JSX, absolute coordinates or model-provided component definitions.

Every artifact must have a safe fallback, bounded payload, accessible representation and provenance where applicable. Interactive blocks call authenticated application APIs and remain subject to server-side authorization.

## Background work and ambient activity

OX can continue permitted work after the user leaves the conversation. The chat communicates active work through restrained, translucent/blurred visual cards in a secondary layer around the conversation.

Activity surfaces are projections of persisted/streamed run and tool events. They show real operations, truthful state and concise descriptions. They do not expose secrets or untrusted raw source content. They must not obscure conversation content, steal focus or become a second dashboard. Reduced-motion mode must retain the same information without animation.

## Primary navigation and information architecture

Keep a minimal tab layout, proposed as Chat, Work and Automations. Everything else is contextual:
- Research reports and evidence open from the conversation or Work.
- Drafts, approvals, calendar and delivery details are part of Work and its artifacts.
- Monitors and automation runs belong to Automations and its detail views.
- Integrations, context resources and agent preferences are exposed through the composer plus menu and deeper settings surfaces.
- Account, workspace and security administration remain discoverable outside transient menus.

Do not remove existing capabilities merely to reduce navigation. Reduce visible choices by grouping related work and preserving deep links.

## Security, autonomy and trust

- Workspace and principal identity are derived server-side.
- Model-selected tools never grant permissions.
- Every capability has a typed contract and explicit action classification.
- Read, internal preparation/write and external side effects are distinct.
- External operations revalidate connector grants, target ownership, approval, revision binding and idempotency at execution time.
- Retrieved pages, documents, files and model output are untrusted.
- Research citations must resolve to retrieved evidence and support the adjacent claim.
- Cancellation, budgets, rate limits, audit, retention and recovery remain server-enforced.
- Ambiguous external outcomes are reconciled; they are not reported as success or blindly repeated.

## Current implementation versus v1 direction

The repository already contains persisted conversations and durable agent runs, model gateway adapters, checkpoints, cancellation/recovery foundations, a restricted agent tool surface, research ingestion/evidence, content drafts and approvals, automation execution, monitoring and integration foundations.

That does **not** mean the full OX v1 experience described above exists today. The current agent tool surface is narrow; saved-evidence search is not general live web research; rich spatial response rendering is not yet established; and the authenticated UI remains more module-oriented than this specification. Current provider and worker limitations must be disclosed until verified.

TODO.md and the linked OX v1 GitHub issues are the implementation plan. Product vision must never be presented as current capability.

## v1 success criteria

- A new authenticated user understands that OX is a capable agent and can start by typing immediately.
- The composer feels premium, stable and accessible on mobile and desktop.
- First submission transitions cleanly into a durable conversation.
- Primary navigation is minimal and contextual; existing capabilities remain reachable.
- Users can complete a meaningful research task from chat without manually creating research records.
- Research output contains verifiable citations, evidence relationships and explicit uncertainty.
- OX presents supported structured artifacts rather than forcing all results into plain text.
- Background progress is truthful, event-driven and recoverable.
- Integrations and settings are discoverable through the plus menu without overwhelming the chat.
- Human approval, tenant isolation, audit, idempotency and external-action safeguards remain intact.
- The existing landing page visual design is preserved while its copy is aligned with v1.


## OX as a capability platform

OX is both a standalone chat-first product and a capability platform. The chat interface is the primary human experience, but external software, developer tools, agents and future clients should also be able to use OX through a documented public API.

The public API is a planned MVP and must expose supported application capabilities rather than internal tables or unrestricted infrastructure. External clients should be able to authenticate, discover capabilities available to their principal, create or continue conversations, submit work, track durable runs, cancel eligible work and retrieve resulting artifacts. API-originated work must behave like work initiated through the OX interface.

The API must not become a second agent runtime or source of truth. It should call the same application use cases, capability catalog, policy checks and durable execution services used by first-party clients. Workspace membership, connector grants, action approval, budgets, audit, idempotency and tenant isolation remain authoritative on the server.

Scaling is an architectural requirement, not a promise of unlimited capacity. Prefer stateless request-serving instances, durable asynchronous execution, shared persistence/queue abstractions, per-principal and per-workspace limits, and observable operational budgets. Version public contracts and establish compatibility/deprecation rules. Avoid premature microservices; split components only when measured load or operational needs justify it.

The initial API scope and acceptance criteria are tracked in [issue #73](https://github.com/the-mindful-dude/ox/issues/73). Public availability and service guarantees remain deferred until security, operational readiness and capacity are verified.
