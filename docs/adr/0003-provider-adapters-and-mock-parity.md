# ADR 0003: Provider adapters and mock parity

- Status: Accepted
- Date: 2026-11-30

## Context

The MVP needs realistic mocked social and research integrations while preserving a migration path to official APIs. Provider capabilities vary and cannot be represented as one uniform API.

## Decision

Define capability-specific ports in the application layer. Mock adapters implement the same contracts as live adapters and identify all simulated results. Provider-specific SDKs and OAuth details remain inside adapters.

## Consequences

- Use cases are testable without network calls.
- Live providers can be introduced incrementally.
- Unsupported capabilities remain explicit.
- Mock metrics and publishing outcomes cannot be presented as live data.
