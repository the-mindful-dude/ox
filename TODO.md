# OX delivery checklist

This checklist records implementation state. Do not mark an item complete because it is planned, mocked or represented in the UI.

## Phase 0 — Repository and interface foundation

- [x] GitHub repository is the source of truth; Floot is not part of the development workflow.
- [x] pnpm monorepo and shared domain/application package boundaries.
- [x] Initial SQL migrations and CI typecheck/test/build workflow.
- [x] Next.js App Router web application deployed to Vercel.
- [x] shadcn/ui component foundation using Radix primitives, CVA and shared class utility.
- [x] Reusable Button, Card, Badge, Input, Textarea, Select, ScrollArea, Separator, Avatar, DropdownMenu, Tabs, Dialog and Tooltip components.
- [x] Shared design tokens with near-black void dark mode and consistent lilac accent.
- [x] Rebuilt responsive workspace shell and core preview pages.
- [ ] Generate and commit a pnpm lockfile; make CI use frozen installs.
- [ ] Add component tests and Playwright smoke tests for navigation, theme, source editing and approval interactions.
- [x] Add focused unit coverage for workspace name normalization and URL-safe slug generation.
- [ ] Verify desktop, tablet and mobile layouts and accessibility with an actual browser session.
- [ ] Confirm Vercel project root, install command and build settings are correct for the monorepo.

## Phase 1 — Identity, workspace and persistence

- [x] Select Better Auth and document the authentication threat model.
- [x] Implement Better Auth sign-in/sign-up/sign-out, persistent sessions and protected server routes.
- [x] Harden canonical OAuth origins: Preview requires VERCEL_BRANCH_URL, production uses its configured canonical origin, and per-deployment VERCEL_URL is excluded from trusted origins.
- [x] Validate additional trusted origins as HTTPS origins only; reject paths, fragments, credentials and malformed values.
- [x] Restrict browser OAuth redirects to the exact HTTPS GitHub authorization endpoint and avoid reflecting provider error messages.
- [x] Add unit coverage for Preview/Production origin selection, missing Preview configuration, trusted-origin allowlisting and invalid origin rejection.
- [x] Personal workspace bootstrap, owner membership and initial role checks.
- [x] Create additional team/project workspaces with normalized names, unique slugs, owner membership and audit activity.
- [x] Persist the active workspace in an HttpOnly same-site cookie; resolve it only through the authenticated user membership join and fall back safely to the personal workspace.
- [x] Add a workspace switcher and create-workspace dialog to the unified application header.
- [x] Team workspace creation with owner membership, authenticated workspace listing and server-validated active-workspace switching; invitations and full membership administration remain outstanding.
- [x] Enforce workspace scope in source and draft API operations.
- [ ] Extend tenant scoping to remaining domain operations and test cross-workspace access.
- [x] Add Neon/Drizzle schema and checksum-verified transactional migration runner.
- [ ] Provision Neon Preview/Production branches, configure DATABASE_URL and apply migrations.
- [x] Add typed Drizzle persistence for workspaces, sources, drafts, approvals and activity.
- [ ] Complete typed adapters for remaining research and agent-runtime tables.
- [x] Persist source registry, drafts, revision-bound approvals and activity events.
- [x] Add workspace-scoped brand profile editing with optimistic version checks.

## Phase 2 — Brand and social account registry

- [x] Editable brand profile: niche, audience, positioning, voice, tone, pillars and exclusions.
- [x] Social account registry and capability/permission model.
- [x] OAuth state validation, X PKCE, callback verification and AES-256-GCM encrypted token storage for X and LinkedIn.
- [x] Token refresh where providers issue refresh tokens, local credential revocation and account disconnection.
- [x] Account connection status, provider configuration diagnostics and publish-scope capability checks.
- [ ] Configure OAuth client credentials, OAUTH_ENCRYPTION_KEY and LINKEDIN_API_VERSION in deployment environments.
- [ ] Run live OAuth and text-post verification using dedicated test accounts before enabling the publishing safety gate.

## Phase 3 — Research operations

- [x] Research question and saved brief domain model with draft/ready/archived states.
- [x] Workspace-scoped evidence records with source provenance and explicit brief-to-evidence links; ingestion uses a provider-neutral adapter registry.
- [x] On-demand RSS/Atom feed ingestion with workspace-scoped records, source provenance and deduplication.
- [x] On-demand website article ingestion with canonical URL normalization, bounded HTML extraction, metadata, content hashes and extraction provenance.
