# ADR 0001: Shared backend for web and Android

- Status: Accepted
- Date: 2026-11-30

## Context

OX must support web and Android without duplicating business rules, integrations, agent execution or persistence. Duplicated clients would drift on approval, scheduling and provider behavior.

## Decision

Use one backend and shared domain/application packages. Web and Android are presentation clients over the same authenticated API. Native-specific UX is allowed; duplicate business logic is not.

## Consequences

- API contracts become stable product boundaries.
- Server-side authorization and validation apply consistently.
- Android can ship independently of web UI releases.
- Shared UI components are optional; shared domain semantics are mandatory.
