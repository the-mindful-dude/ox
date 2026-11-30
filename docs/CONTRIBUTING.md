# Contributing

## Working agreements

- Read the product requirements, architecture, security and relevant ADRs before changing boundaries.
- Keep changes focused. Do not replace working subsystems with simplified versions without an explicit migration plan.
- Prefer small, reviewable changes with tests.
- Do not commit secrets, access tokens, user data, generated credentials or production exports.
- Document architectural changes in an ADR.

## Code boundaries

- Domain packages contain framework-independent types and invariants.
- Application packages implement use cases against ports.
- Adapters implement provider and persistence ports.
- UI calls application APIs; it does not call provider SDKs directly.
- Agent tools call the same application use cases as the UI and must enforce authorization independently.

## Required checks

Before a change is considered complete:
1. Typecheck affected packages.
2. Run unit tests for changed use cases and state transitions.
3. Run authorization tests for changed endpoints.
4. Verify light and dark themes if UI changes are involved.
5. Update documentation when behavior or boundaries change.

## Commit style

Use conventional commit prefixes such as `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, and `security:`.

## Pull requests

A PR should state the problem, design decision, changed boundaries, test evidence, migration requirements and known limitations. Screenshots are useful for visual changes.
