# Delivery roadmap

## Phase 0 — Repository and interface foundation
- [x] OX product direction and architecture boundaries documented.
- [x] GitHub repository established as the source of truth; Floot removed from the development workflow.
- [x] pnpm monorepo, shared domain/application packages, initial migrations and CI workflow.
- [x] Next.js App Router web application deployed to Vercel.
- [x] Source-controlled shadcn/ui component foundation using Radix primitives and CVA.
- [x] Black-void dark theme with consistent lilac accent and reusable responsive workspace shell.
- [ ] Commit pnpm lockfile and switch CI to frozen installs.
- [ ] Add UI component and Playwright smoke tests.
- [ ] Verify responsive layouts and accessibility in a real browser.

## Phase 1 — Identity, workspace and persistence
- [x] Select Better Auth and document the authentication threat model.
- [x] Implement Better Auth sign-in/sign-up/sign-out, persistent sessions and protected server routes.
- [x] Personal workspace bootstrap, owner membership and initial role checks.
- [ ] Team workspace creation, invitations and full membership administration.
- [x] Enforce workspace scope in implemented source and draft API operations.
- [ ] Extend tenant-scoped repositories and authorization tests to all domain operations.
- [x] Add Neon/Drizzle schema and a checksum-verified transactional migration runner.
- [ ] Provision Neon Preview/Production branches, configure DATABASE_URL and apply migrations.
- [x] Add typed Drizzle persistence for personal workspaces, sources, drafts, approvals and activity.
- [ ] Complete typed models/adapters for remaining legacy tables.
- [x] Persist source registry, drafts, revision-bound approvals and activity events.
- [x] Add workspace-scoped brand profile editing and version checks.
- [ ] Add tenant-isolation and authorization tests before onboarding real users.

## Phase 2 — Brand and social account registry
- [ ] Editable brand profile: niche, audience, positioning, voice, tone, pillars and exclusions.
- [ ] Social account registry and capability/permission model.
- [ ] OAuth state validation, PKCE where supported, callback verification and encrypted token storage.
- [ ] Token refresh, revocation and provider disconnection lifecycle.
- [ ] Account connection health and permission diagnostics.

## Phase 3 — Research operations
- [ ] Research question and brief domain model.
- [ ] Source adapter ports and normalized source/evidence schema.
- [ ] RSS and website ingestion with canonical URL normalization.
- [ ] Reddit adapter after API capability and policy verification.
- [ ] daily.dev adapter after API capability verification.
- [ ] Deduplication, provenance, publication timestamps and relevance ranking.
- [ ] Research run lifecycle, retries, cancellation and saved briefs.

## Phase 4 — Agent runtime
- [x] Tenant-scoped conversations and persistent messages.
- [ ] Model provider abstraction and per-workspace model configuration.
- [ ] Server-side tool registry, schemas, allowlists and permission checks.
- [ ] Prompt-injection handling for untrusted source material.
- [x] Persisted conversation/message APIs and idempotent run/outbox creation.
- [x] Local deterministic demo execution with persisted assistant replies and run completion events.
- [x] Agent UI connected to persistent conversation/message APIs.
- [ ] Separate background worker, durable leases, retries, cancellation and timeouts.
- [ ] Free-tier hosted LLM adapter, usage budgets, tool authorization and observability.

## Phase 5 — Content and approvals
- [ ] Shared content idea and platform-specific variant model.
- [ ] Revision history and immutable revision binding for approvals.
- [x] Content editing with optimistic concurrency and immutable revision history.
- [ ] AI regeneration and provider-specific platform constraint validation.
- [x] Approval/rejection lifecycle with actor, timestamp, revision binding and audit record.
- [ ] Enforce approval server-side; never trust client state.
- [ ] Calendar and timezone-aware scheduling.

## Phase 6 — Publishing and analytics
- [ ] Provider-specific publishing adapters and capability checks.
- [ ] Idempotent publish operation and provider reconciliation.
- [ ] Explicit approval and revision verification at publish time.
- [ ] Retry policy for transient provider errors only.
- [ ] Provider-backed analytics with source and freshness metadata.
- [ ] Delivery notifications and unified activity timeline.

## Phase 7 — Android and production operations
- [ ] Android client consumes the same authenticated API and shared domain contracts.
- [ ] Push notifications for approvals, run completion and failures.
- [ ] Rate limiting, abuse controls and cost budgets.
- [ ] Backup/restore drills, incident response and retention policy.
- [ ] Security review and production release checklist.
- [ ] Domain, legal/provider terms review and app distribution preparation.

## Release gates

No live publishing release until tenant isolation, encrypted credentials, revision-bound approval, idempotency and provider permission checks pass automated tests. No agent execution with external tools until authorization, prompt-injection boundaries, auditability, cancellation and usage limits are verified.

### Agent runtime persistence increment
- [x] Workspace-scoped conversation and message persistence.
- [x] Idempotent run creation and transactional outbox enqueue.
- [x] Ordered run-event storage for durable progress history.
- [x] Inline deterministic demo provider executes queued runs without external API keys.
- [x] Agent UI loads and persists conversation history across reloads.
- [ ] Separate background worker, lease recovery, retry/cancellation controls and live LLM provider remain outstanding.
