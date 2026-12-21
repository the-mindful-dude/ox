# AGENTS.md — OX repository operating contract

These instructions apply to every human and AI contributor working in this repository. Read this file and TODO.md before making changes. Requirements are mandatory unless an explicit maintainer decision changes them.

## Product and architecture invariants

1. OX is an agentic operations platform: it connects triggers, monitors, context, agents, tools and integrations into durable, policy-governed workflows. Social media management and research are solution areas, not the product boundary.
2. The web and Android clients are presentation clients. Business rules, permissions, approvals, persistence, integrations and durable execution belong behind application APIs.
3. Dependencies point inward: apps → application → domain. Adapters implement inward-facing ports. Domain code must not import React, SQL drivers or provider SDKs.
4. Every workspace-owned record, repository operation, API request and background task must be scoped to an authenticated workspace and principal.
5. Never trust workspace identifiers, roles, approval claims or provider instructions supplied in prompts or external source content.
6. AI output is a proposal, not authority. Consequential external actions require explicit, auditable authorization; approval policy is enforced server-side and may be configured per action class.
7. Do not represent preview/mock behavior as a live integration. Label it visibly and keep the health endpoint truthful. Product vision and implemented/production-enabled capabilities must be clearly distinguished.
8. Preserve existing requirements and working behavior. Do not silently reduce scope, replace architecture or remove functionality to make a task easier.

## Frontend and design-system contract

- Use the repository's shadcn/ui component layer for all UI controls and common surfaces. Components live in apps/web/components/ui and are source-controlled.
- Do not create raw browser-native buttons, inputs, textareas, selects, checkboxes, radios, switches, dialogs, menus, tabs, tooltips or scroll areas inside feature pages. Use the matching reusable shadcn/ui component.
- Native elements may exist inside the implementation of a shadcn component where required by the underlying primitive. Feature pages must consume the reusable component API.
- Use Radix-backed shadcn primitives for accessible behavior. Do not replace a custom select/menu/dialog with a browser-native control.
- Use cn() from apps/web/lib/utils.ts for component class composition.
- Feature pages must not duplicate primitive styles. Keep primitive styles in globals.css and product composition styles in scoped feature styles.
- Avoid visible native scrollbars. Use the shared ScrollArea component for bounded scroll regions and maintain a consistent custom scrollbar treatment.
- Reuse shared page headings, cards, badges, buttons, inputs, status labels and layout patterns. Extract a component when a pattern is repeated or has independent behavior.
- Dark mode uses a near-black void canvas (#050506) and charcoal surfaces. The signature lilac accent remains #8874cf in both themes. Do not tint the entire dark canvas purple.
- Maintain contrast, keyboard navigation, visible focus, accessible names, responsive behavior and reduced-motion support.
- Do not add decorative charts that imply real performance. Illustrative/demo visualizations must be labeled as such; provider metrics must be sourced from provider data.
- Do not add animation for decoration alone. Motion should clarify state or hierarchy and respect prefers-reduced-motion.

## Engineering standards

- TypeScript strict mode is required. Avoid any; validate untrusted input at boundaries.
- Keep components focused and composable. Avoid large monolithic page components and duplicated business logic.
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
