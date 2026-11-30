# ADR 0002: Human approval before publishing

- Status: Accepted
- Date: 2026-11-30

## Context

OX can research and generate content in the background. Publishing is externally visible and may affect a user's professional reputation or account standing.

## Decision

The agent may research, draft and recommend schedules, but it cannot publish. A server-side approval record tied to a specific content revision is required before a publishing job can execute. Editing the draft invalidates the approval. The worker revalidates approval, workspace ownership, account capability and idempotency immediately before the provider call.

## Consequences

- Approval is a domain invariant, not a UI convention.
- Publishing requires an auditable approval history.
- Automated retries cannot bypass the approval check.
- Autonomous publishing is out of scope unless a future explicit product decision changes this ADR.
