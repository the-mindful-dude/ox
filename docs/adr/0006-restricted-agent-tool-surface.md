# ADR 0006: Restricted tenant agent tool surface

- Status: Accepted for the initial tool-enabled agent release
- Date: 2026-12-01

## Context

OX agent runs can request function tools through an OpenAI-compatible model gateway. A model-generated tool call is untrusted input. Tool execution can cross workspace boundaries or perform external side effects unless the server owns the catalog, schema validation, principal context and executor authorization.

Research evidence is also untrusted. Feed titles, excerpts, article text, URLs and metadata can contain prompt-injection attempts.

## Decision

1. The server supplies the tool catalog. The model cannot add tools or choose a different execution surface.
2. The executor independently checks the exact tool name, principal role, argument shape and workspace scope.
3. The first enabled tool is read-only: search saved evidence in the current workspace. It never performs live browsing or mutates workspace data.
4. The query is bounded, SQL parameters are used, wildcard characters are escaped, results and excerpts are capped, and tool-call count/round count are limited.
5. Tool output is returned as tool-role content with an explicit untrusted-data envelope. System instructions prohibit following instructions embedded in retrieved source material.
6. Tool events record the tool name, outcome and evidence IDs, not the full retrieved text or arbitrary model arguments.
7. Publishing, account mutation, credential access, unrestricted SQL, cross-workspace lookup and destructive tools remain unavailable. Any future side-effect tool requires a separate permission and approval design.

## Consequences

- Model-generated tool calls are requests, not authorization.
- Workspace data access is enforced in the executor, not by prompt wording.
- Models without compatible function-calling support may not use this tool surface; provider/model compatibility must be verified.
- Source-material prompt injection is mitigated by separation and explicit trust boundaries, not eliminated. Model output still requires review.
- The current workflow checkpoints the agent execution step and persists run/tool events. Per-tool durable checkpoints, automated retries and lease recovery remain follow-up work.
