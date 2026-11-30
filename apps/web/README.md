# OX Web Application

The web client is a Next.js App Router application in this directory. Run it from the repository root with pnpm --filter @ox/web dev.

## UI architecture

- Feature composition lives in app/.
- Source-controlled shadcn/ui components live in components/ui/.
- Radix primitives provide accessible interaction behavior.
- CVA defines component variants; lib/utils.ts exposes cn() for class composition.
- Shared color and typography tokens live in packages/design-tokens.
- Primitive styles live in app/globals.css; workspace composition styles live in app/workspace.css.

Feature pages must consume shared UI components rather than native browser controls. Use ScrollArea for bounded scrolling; native scrollbars are globally suppressed.

## Preview boundary

The current web experience is an early release preview, not a production-ready multi-tenant product. Better Auth sessions, personal workspace bootstrap, workspace-scoped source persistence, brand profile persistence, draft persistence, immutable revision history and revision-bound approval writes are implemented. Neon must still be provisioned and migrations applied in each environment. Team workspace administration, email verification, live AI, research ingestion, social OAuth, publishing and durable schedules remain unimplemented. The health endpoint reports configuration state and keeps live integrations disabled.

See the root AGENTS.md, TODO.md and docs/SECURITY.md before extending the application.


## Authentication and database setup

See docs/SETUP.md for the complete setup procedure.

Required server environment:
- DATABASE_URL: Neon PostgreSQL connection string (use a pooled connection string for the web application).
- BETTER_AUTH_SECRET: a random secret of at least 32 characters; a separate value is provisioned for each Vercel environment.
- BETTER_AUTH_URL: canonical production origin only. Preview deployments infer their host from the request.

The current authenticated workspace supports persistent source records and content drafts. Research ingestion, live agent execution, OAuth/social account connections, scheduling and publishing are still disabled.
