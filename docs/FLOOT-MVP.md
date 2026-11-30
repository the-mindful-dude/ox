# Floot MVP implementation notes

## Current interactive project

The OX interactive MVP is currently hosted in Floot. This repository contains the product specification, architecture decisions, initial shared packages and database migration definitions. The full Floot source has not yet been synchronized into this GitHub repository, so this repository is not yet a standalone deployable application.

## Changes made in the Floot project

- Product metadata and in-app identity changed from SocialHQ to OX.
- Added a lilac-purple design system with light and dark tokens.
- Changed interface typography to Instrument Serif and IBM Plex Sans, reserving IBM Plex Mono for compact metadata.
- Added a sign-in/register page and protected the main workspace.
- Added Agent, Research, Sources and Brand Profiles navigation surfaces.
- Added responsive layouts and theme persistence.
- Provisioned email/password authentication and PostgreSQL.
- Created initial durable agent tables for conversations, messages, queue, memory, approvals and recurring jobs.
- Added a staff/tenant agent surface with restricted tool allowlist and server-side handoff checks.
- Added hosted web search to the tenant-facing agent turn loop.
- Prevented tenant-facing context construction from reading the global owner memory tree.
- Corrected existing TypeScript issues in agent SQL environment access and Zod record schemas.

## Current limitations

- The Agent page's composer is not yet connected to the tenant-scoped chat endpoints.
- Workspace bootstrap and tenant-scoped brand/source/account CRUD are not yet wired into the UI.
- Recurring task primitives exist, but tenant-scoped schedule tool wiring and user-facing controls are unfinished.
- The visible source list and research cards are configuration concepts, not live provider connections.
- Social OAuth and external publishing are not implemented.
- The Floot database currently has the authentication and agent runtime tables; the workspace/content schema in `packages/data/migrations` is the repository's target schema and has not been applied to the Floot database.
- The first registered user has not yet been promoted to the initial admin role; do not expose owner-only agent endpoints to ordinary accounts until the registration and endpoint authorization gates are completed.

## Synchronization procedure

When Floot build actions are available again:

1. Read the latest Floot project file inventory.
2. Export the complete application-owned source, including page layouts, components, endpoints, helpers, migrations and configuration.
3. Compare against the target package boundaries in `docs/ARCHITECTURE.md`.
4. Preserve the working Floot runtime while extracting shared domain and application logic into packages.
5. Add the actual web client under `apps/web`; add the Android client as a backend consumer, not a second business-logic implementation.
6. Run Floot typecheck, GitHub Actions typecheck/tests and a responsive light/dark visual review.
7. Update this document and the roadmap with verified outcomes.

Do not mark the app as production-ready until the source is reproducible from GitHub and all tenant, approval and publishing tests pass.
