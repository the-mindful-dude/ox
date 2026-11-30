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

The current web experience is an interactive preview, not a production-ready multi-tenant product. Its data is in-memory demo data and resets on reload. Authentication, persistent PostgreSQL repositories, live AI, live research connectors, social OAuth, publishing and durable schedules remain unimplemented. The health endpoint reports the same capability boundary.

See the root AGENTS.md, TODO.md and docs/SECURITY.md before extending the application.
