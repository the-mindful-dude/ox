# ADR 0005: Separate agent runtime, model gateway and model selection

- **Status:** Accepted as the current architecture boundary; runtime vendor decision remains open.
- **Date:** 2026-12-01

## Context

OX must not be coupled to a single AI model or model vendor. Workspace users need to select a gateway, upstream provider and model. The project also needs durable agent execution, but the existing OX database already owns workspace-scoped conversations, messages, runs, idempotency, approvals and audit records.

Vercel eve is a possible agent runtime. Vercel AI Gateway and Cloudflare AI Gateway are possible model gateways. These products operate at different layers and should not be treated as interchangeable.

## Decision

1. OX owns the product's identity, workspace authorization, conversations, run IDs, approvals, content and audit state.
2. Agent execution is behind a replaceable runtime port. Vercel eve, Cloudflare Agents/Workflows or a custom worker may implement it after a technical evaluation.
3. Model inference is behind a separate gateway adapter. The first adapters are Vercel AI Gateway and Cloudflare AI Gateway.
4. The selected upstream provider/model is workspace-scoped. The gateway and model IDs are captured in each new run's immutable input snapshot.
5. Only server-managed gateway credentials are supported initially. They are not stored in workspace tables or returned to the client.
6. The deterministic local demo remains the no-credential fallback and is never represented as an LLM.

## Consequences

- Model/provider selection does not require a runtime migration.
- Runtime selection does not require changing the model catalog or gateway adapter.
- OX can later add direct provider adapters or user BYOK without rewriting the conversation/run domain.
- A run preserves which gateway/provider/model it used.
- A user can select a model that is supported by the configured gateway but might be unavailable due account permissions, quota, billing or upstream availability; runtime errors must be surfaced clearly and recorded safely.
- Cloudflare's account catalog endpoint exposes Workers AI models; third-party models can be selected using the exact provider/model identifier supported by Cloudflare AI Gateway.
- The current gateway execution path is inline. The outbox/lease-based worker remains a required follow-up.

## Vercel eve evaluation gate

Before adopting eve, implement a spike that verifies OX-to-eve session/turn correlation, workspace authorization, run idempotency, tool boundaries, dynamic per-run model selection (including Cloudflare), cancellation, checkpoint recovery, durable scheduling and tracing. OX remains authoritative if the spike succeeds. Do not create duplicate workspace conversations or approval state in the runtime.

## References

- https://vercel.com/eve
- https://github.com/vercel/eve/blob/main/docs/agent-config.md
- https://developers.cloudflare.com/ai-gateway/usage/rest-api/
- https://vercel.com/docs/ai-gateway
