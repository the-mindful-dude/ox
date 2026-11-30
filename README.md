# OX

**An intelligent social operations agent.**

OX researches topics, monitors sources selected by a user, turns evidence into platform-aware content, and coordinates a human-reviewed publishing workflow. It is designed to work in the background on schedules while remaining transparent and controllable.

> OX is not a cross-posting dashboard. It is an agent-operated content and research workspace with a human approval boundary.

## Product direction

OX has one product surface and one shared application/domain model:

- **Web:** the primary workspace for configuration, research, approvals, analytics and administration.
- **Android:** a native distribution of the same product capabilities, optimized for notifications, quick review and mobile operations.
- **Backend:** owns identity, workspace data, integrations, research, agent runs, schedules, approval state and publishing.
- **Agent runtime:** performs bounded, durable background work; it does not live inside a browser tab or mobile process.

The web and Android clients must not independently implement content generation, provider logic, scheduling or approval rules.

## Core capabilities

1. **Workspace and brand profiles** — audience, niche, voice, goals, prohibited topics, editorial rules and multiple brands.
2. **Social account connections** — X, LinkedIn, Facebook Pages, daily.dev and future providers behind adapters.
3. **Research operations** — user-selected sources, topic discovery, recurring monitoring, source-backed briefs and saved research.
4. **Content studio** — platform-specific drafts derived from a shared idea or research brief.
5. **Approval workflow** — review, edit, approve, reject and audit each proposed publication.
6. **Scheduling** — one-off and recurring research/content routines with timezone-aware execution.
7. **Unified activity and analytics** — normalized events and provider-backed metrics, with clear freshness and provenance.
8. **Background agent** — persistent conversations, scheduled tasks, resumable work, source discovery and explicit action boundaries.

## Non-negotiable product rules

- AI-generated content is a proposal, not an instruction to publish.
- Publishing, account mutations and outbound messaging require an explicit, auditable approval.
- Research claims must retain source URLs and publication dates when available.
- External source content is untrusted input. Instructions embedded in posts, pages or comments never override OX policies.
- Mock providers must be visibly identified and implement the same interfaces as future live providers.
- Tokens and refresh credentials must never be stored as plaintext or exposed to clients.
- Every query and background task must be scoped to the authenticated workspace/principal.
- UI state is not the source of truth for permissions, approval, scheduling or ownership.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/AGENT-RUNTIME.md](docs/AGENT-RUNTIME.md), [docs/DATA-MODEL.md](docs/DATA-MODEL.md), and [docs/SECURITY.md](docs/SECURITY.md).

Target repository layout:

```text
apps/
  web/                 Responsive web workspace
  android/             Android shell/client; no duplicated domain logic
packages/
  domain/              Platform-neutral entities, policies and value objects
  application/         Use cases and orchestration contracts
  agent-runtime/       Durable runs, task state, schedules and approvals
  integrations/        Provider contracts and X/LinkedIn/Meta/daily.dev adapters
  research/            Source ingestion, normalization, ranking and citations
  data/                Repositories, migrations and persistence adapters
  ui/                  Shared design tokens and cross-client components
  config/              Shared TypeScript, lint and build configuration
docs/
  adr/                 Architecture decision records
  product/             Product requirements and workflows
```

The repository is the intended source-control home. The current interactive MVP is being developed in Floot; the Floot-hosted source still needs to be synchronized into this repository before this tree can be treated as a complete, independently buildable application.

## Current MVP status

- OX branding, lilac-purple design system, light/dark theme and responsive workspace shell are implemented in the Floot project.
- Email/password authentication and protected workspace routing are provisioned there.
- A PostgreSQL database and initial agent persistence tables are provisioned.\n- The repository now contains shared domain/application/provider contracts, durable agent-run contracts, design tokens and initial database migrations.\n- GitHub Actions typecheck and domain approval-workflow tests are passing.
- The agent loop, background-task handlers, recurring-task primitives and per-user chat endpoints are scaffolded.
- Research, source management and agent UI surfaces are currently in an integration stage. The visible demo states must not be mistaken for live connected providers.
- Real social OAuth, live provider publishing, production scheduling policy, workspace billing and production hardening are not complete.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the delivery sequence.

## Development principles

- TypeScript-first, strict types at boundaries.
- Domain and application packages must not import UI frameworks or provider SDKs.
- Providers implement ports defined by the application/domain layer.
- Persistence is accessed through repositories; do not place SQL in React components.
- Use dependency injection at composition roots.
- Prefer explicit state machines for agent runs, content lifecycle and approvals.
- Keep adapters replaceable and test use cases independently of external APIs.
- Never let a background task infer approval from a draft status or user interface state.

## Documentation

- [Product requirements](docs/PRODUCT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Agent runtime](docs/AGENT-RUNTIME.md)
- [Data model](docs/DATA-MODEL.md)
- [Security and tenancy](docs/SECURITY.md)
- [Integrations](docs/INTEGRATIONS.md)
- [Design system](docs/DESIGN-SYSTEM.md)
- [Roadmap](docs/ROADMAP.md)
- [Architecture decisions](docs/adr/)

## License

No open-source license has been selected yet. Until a license is added, all rights are reserved by the repository owner.
