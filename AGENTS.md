# AGENTS.md — OX repository operating contract

These instructions apply to every human and AI contributor working in this repository. Read this file and TODO.md before making changes. Requirements are mandatory unless an explicit maintainer decision changes them.

## Product and architecture invariants

1. **OX v1 is a chat-first agent and researcher.** Conversation is the primary user interface; OX should understand intent, select authorized capabilities, perform research and work, and return useful results as rich artifacts. Durable automations, monitors, integrations and domain capabilities support this experience but must not become a disconnected collection of primary destinations. The authenticated entry state is composer-first; Chat is the default experience. Keep a minimal tab layout (Chat, Work, Automations unless product review justifies a smaller set).
2. The web and Android clients are presentation clients. Business rules, permissions, approvals, persistence, integrations and durable execution belong behind application APIs.
3. Dependencies point inward: apps → application → domain. Adapters implement inward-facing ports. Domain code must not import React, SQL drivers or provider SDKs.
4. Every workspace-owned record, repository operation, API request and background task must be scoped to an authenticated workspace and principal.
5. Never trust workspace identifiers, roles, approval claims or provider instructions supplied in prompts or external source content.
6. AI output is a proposal, not authority. Consequential external actions require explicit, auditable authorization; approval policy is enforced server-side and may be configured per action class.
7. Do not represent preview/mock behavior as a live integration. Label it visibly and keep the health endpoint truthful. Product vision and implemented/production-enabled capabilities must be clearly distinguished.
8. Preserve existing requirements and working behavior. Do not silently reduce scope, replace architecture or remove functionality to make a task easier.

## Frontend and design-system contract

- Use the repository's shadcn/ui component layer for all UI controls and common surfaces. Components live in apps/web/components/ui and are source-controlled.
- OX v1 is conversation-first. The composer is the primary entry and remains available at the bottom of the initial state and chat view. The plus menu is the contextual access point for attachments, resources, integrations, capabilities and agent preferences; it must not become an unstructured dumping ground.
- Preserve the existing public landing page visual design when updating OX v1 messaging. Do not redesign its established hero, layout, visual identity or motion unless a separate explicit issue authorizes that work.
- Keep primary authenticated navigation minimal and contextual. Do not reintroduce separate top-level destinations for every domain object or capability.
- Do not create raw browser-native buttons, inputs, textareas, selects, checkboxes, radios, switches, dialogs, menus, tabs, tooltips or scroll areas inside feature pages. Use the matching reusable shadcn/ui component.
- Native elements may exist inside the implementation of a shadcn component where required by the underlying primitive. Feature pages must consume the reusable component API.
- Use Radix-backed shadcn primitives for accessible behavior. Do not replace a custom select/menu/dialog with a browser-native control.
- Use cn() from apps/web/lib/utils.ts for component class composition.
- Feature pages must not duplicate primitive styles. Keep primitive styles in globals.css and product composition styles in scoped feature styles.
- Avoid visible native scrollbars. Use the shared ScrollArea component for bounded scroll regions and maintain a consistent custom scrollbar treatment.
- Reuse shared page headings, cards, badges, buttons, inputs, status labels and layout patterns. Extract a component when a pattern is repeated or has independent behavior.
- Rich chat output must use a typed, versioned component registry. Never render arbitrary model-generated HTML, CSS, JavaScript, JSX, dynamic imports or executable URLs. Validate every block and provide safe text fallback behavior.
- Ambient activity visuals must be driven by real persisted/streamed execution events. Never fabricate progress with timers or decorative animations. Respect reduced motion and never obscure messages or controls.
- Dark mode uses a near-black void canvas (#050506) and charcoal surfaces. The signature lilac accent remains #8874cf in both themes. Do not tint the entire dark canvas purple.
- Maintain contrast, keyboard navigation, visible focus, accessible names, responsive behavior and reduced-motion support.
- Do not add decorative charts that imply real performance. Illustrative/demo visualizations must be labeled as such; provider metrics must be sourced from provider data.
- Do not add animation for decoration alone. Motion should clarify state or hierarchy and respect prefers-reduced-motion.

## Engineering standards

- TypeScript strict mode is required. Avoid any; validate untrusted input at boundaries.
- Keep components focused and composable. Avoid large monolithic page components and duplicated business logic.
- Do not put unrelated routes, page state, data fetching, business rules, composer logic, activity state, artifact rendering and styling into one file. Route files should compose focused modules, not own the entire feature.
- Separate UI presentation, client state/orchestration, application use cases, domain rules, persistence and provider adapters. React components must not contain database queries, authorization policy or provider SDK calls.
- Establish explicit typed contracts between modules. Extract by domain responsibility and independent behavior, not arbitrary line-count splitting. Avoid circular dependencies and duplicate sources of truth.
- Share capability contracts across interactive agent and automation execution where their semantics are the same. Server-side authorization remains authoritative; model-selected tools never grant permissions.
- Use server components by default. Add "use client" only for actual client interaction or browser APIs.
- Keep secrets, OAuth tokens and provider credentials server-side. Never commit secrets or log authorization headers.
- Use repository/application interfaces for data access; do not put database calls in React components.
- Every externally visible operation must be idempotent where retries are possible and must carry an audit trail.
- Prefer explicit lifecycle/state transitions over loosely coupled booleans.
- Add tests for domain invariants, use cases, authorization boundaries and state transitions. UI interactions need component or browser-level coverage.

## Git branch and release workflow

- All implementation work and commits must be made directly on the existing `dev` branch.
- Do not create, checkout, rename or push a new branch for feature work. Do not resume work on historical feature branches.
- Treat `main` as the release integration target. Prepare changes on `dev` and open a pull request from `dev` to `main` when requested.
- Opening a pull request does not authorize merging it. Leave it open unless the maintainer explicitly asks to merge.

## Change workflow

1. Inspect the relevant docs, source, tests and current branch state before editing.
2. State the intended scope and any unresolved assumptions.
3. Make a coherent, reviewable change; do not mix unrelated refactors.
4. Run formatting, typecheck, tests and production build where the environment permits.
5. Inspect CI/deployment output. Never claim a check passed unless its result was observed.
6. Update this repository's docs and checklist to reflect what is actually implemented.
7. Report changed files, verified checks, known gaps and the next dependency.

## Release safety

- No real publishing until workspace isolation, token encryption, explicit approval, revision binding, idempotency and provider permission checks are tested.
- No live agent tools until tool authorization, prompt-injection boundaries, timeouts, budgets, audit records and cancellation are implemented.
- No production user data until authentication, authorization, tenant isolation, migrations, backup/restore and operational logging are in place.


## OX v1 product and interaction contract

- Treat docs/PRODUCT.md, docs/CHAT-EXPERIENCE.md and docs/RICH-RESPONSES-AND-RESEARCH.md as the product/experience source of truth for v1. TODO.md links implementation phases to GitHub issues; do not silently change phase scope.
- Users should be able to describe desired outcomes in natural language. Do not require manual creation of research briefs, evidence records, content records or workflow definitions when OX can safely create them from the conversation.
- The plus menu exposes optional context and configuration. The agent chooses among authorized capabilities automatically when appropriate; user selection is not a substitute for server-side policy.
- Research must be evidence-grounded. Claims, citations, source access and progress must never be fabricated. Distinguish live discovery, configured-source ingestion and search over saved evidence.
- Rich outputs may include structured reports, tables, charts, diagrams, timelines, maps, media and interactive components as implemented. Spatial placement hints (center/top/bottom/left) are semantic and responsive, not arbitrary absolute positioning.
- Background activity surfaces communicate actual execution state. When granular events are unavailable, show only the truthful coarse run state.
- Keep human approval, tenant isolation, audit, idempotency, cancellation, budgets and external-side-effect safeguards intact while simplifying the user experience.
- Do not describe planned or unverified capabilities as currently available. Every new UI affordance must correspond to an implemented capability or be clearly marked unavailable/deferred.

## File and module boundaries (mandatory)

- A feature must not be implemented as one large page/component file. Split route composition, view components, hooks/state, API clients, schemas/contracts and styles by responsibility.
- Keep each module cohesive and give it one clear reason to change. Prefer small components and focused service modules over broad "utils" or "manager" files.
- Keep domain and application logic independent of React, Next.js, SQL drivers and provider SDKs. Put infrastructure behind adapters and application ports.
- Keep response block schemas/validation separate from individual renderers; keep execution-event normalization separate from activity-card presentation; keep composer state separate from the plus-menu presentation.
- Do not duplicate capability definitions between agent and automation runtimes. If a shared contract cannot be introduced safely in the current phase, document the temporary boundary and avoid drift.
- When an existing file is already large, do not append another unrelated feature to it. Extract the relevant responsibility with tests as part of the implementation.
- Before finishing, inspect changed files for responsibility creep, duplicated state, circular imports and accidental coupling. Update the relevant architecture/experience docs when a boundary changes.


## Public API and platform evolution

- Treat OX as both a standalone chat-first product and a capability platform for external software, agents and future clients.
- Public API routes are thin transport adapters over the same application use cases used by first-party clients; never duplicate domain logic or expose internal persistence directly.
- Version public contracts. Authenticate external principals, bind every request to authorized workspace scope, enforce least-privilege scopes and support credential revocation.
- Apply the same capability authorization, connector grants, approval, budgets, audit, idempotency, cancellation and tenant-isolation rules to API-originated work as to UI-originated work.
- Long-running work must use durable asynchronous runs with stable identifiers and independently retrievable status, events and artifacts. Do not hold an HTTP request open as the execution lifecycle.
- Define rate limits, quotas, concurrency limits, payload bounds, pagination, timeouts and consistent errors. Instrument latency, failures, queue depth, run duration and usage without exposing secrets.
- Prefer stateless API instances and durable shared infrastructure behind explicit module boundaries. Do not introduce microservices without measured operational justification.
- Public API availability, throughput and service guarantees must not be claimed until security, operations and capacity have been verified.
