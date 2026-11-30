# Delivery roadmap

## Phase 0 — Foundation
- [x] OX product direction and visual identity defined.
- [x] Floot MVP rebranded with purple accent and light/dark themes.
- [x] Authentication and protected workspace provisioned in Floot.
- [x] Initial PostgreSQL and agent persistence tables provisioned.
- [x] Agent tenancy scaffold and server-side tool-surface policy seeded.
- [ ] Synchronize complete Floot source into this repository.
- [x] Add pnpm monorepo workspace, shared domain/application packages, database migrations and CI typecheck/test workflow.

## Phase 1 — Core workspace
- [ ] Workspace bootstrap and membership model.
- [ ] Editable brand profiles and preferences.
- [ ] Social account registry with mock provider adapters.
- [ ] Research source registry and per-source scopes.
- [ ] Unified content draft model and platform variants.
- [ ] Approval history and immutable revision binding.
- [ ] Calendar and unified activity feed.

## Phase 2 — Agent operations
- [ ] Connect the web Agent UI to tenant-scoped chat endpoints.
- [ ] Configure OX system persona, research tools and tool allowlists.
- [ ] Research run orchestration with citations and source provenance.
- [ ] Recurring source monitoring and content planning.
- [ ] Run history, progress, cancellation, retry and timezone handling.
- [ ] Workspace-scoped agent preferences and memory.

## Phase 3 — Live research integrations
- [ ] RSS and website adapter.
- [ ] Reddit research adapter.
- [ ] daily.dev adapter after API capability verification.
- [ ] Evidence extraction, deduplication and topic relevance ranking.

## Phase 4 — Social integrations
- [ ] OAuth state/PKCE and encrypted token storage.
- [ ] X account capabilities and publishing.
- [ ] LinkedIn member/Page capabilities and publishing.
- [ ] Meta Pages and permissions review.
- [ ] Provider-backed analytics and activity synchronization.

## Phase 5 — Web and Android delivery
- [ ] Web app production deployment and domain.
- [ ] Shared API contracts and generated client.
- [ ] Android shell consuming the same backend.
- [ ] Push notifications for approvals, failed runs and scheduled tasks.
- [ ] Android distribution package and Play Store preparation.

## Phase 6 — Production readiness
- [ ] Tenant isolation and authorization test suite.
- [ ] Approval and idempotent publishing test suite.
- [ ] Provider terms, API limits and data retention review.
- [ ] Observability, cost controls and rate limiting.
- [ ] Backup/restore and incident response procedures.
- [ ] Billing and organization administration, if required.

## Release gates

No live publishing release until the approval gate, token storage, tenant isolation and idempotency controls have been tested against real provider APIs. A mock publishing result must always remain visibly marked as simulated.
