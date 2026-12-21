# Vercel Eve runtime evaluation

**Status:** Evaluated; integration deferred.
**Date:** December 20, 2026.
**Scope:** Evaluate Eve as an agent-harness candidate for OX. This is not a deployment or production configuration change.

## Current OX runtime

OX currently depends on `workflow@5.8.0` in `apps/web`. OX owns the application-level execution contract and its PostgreSQL records:

- Workspace-scoped signal intake and deduplication.
- Immutable automation definitions and version-pinned run snapshots.
- Durable dispatch queue, idempotency keys, bounded attempts, leases and dead letters.
- Agent-run records, ordered events, outbox records and workflow run identifiers.
- Immutable workflow-step ledger, exact input hashes and version digests.
- Fenced step claims, lease renewal/recovery and cancellation ordering.
- Immutable checkpoints and append-only, revision/input-bound approval decisions.
- Correlation/causation identity across signals, dispatches, runs, steps, approvals and checkpoints.
- Workspace authorization, action catalog, side-effect policy, budgets and audit records.

Vercel Workflow SDK supplies durable orchestration and replay. It is not the system of record for OX business state or authorization. OX must continue to be able to inspect, reconcile and authorize work from its own database.

## What Eve adds

Eve is a filesystem-first agent framework. Its agent directory defines instructions, skills, tools, connections, channels, subagents, schedules and runtime configuration. On Vercel, Eve sessions execute on Vercel Workflows; the managed stack can also use AI Gateway, Daemons, Sandbox, Blob, Connect and Agent Runs observability.

Relevant benefits for OX include:

- A reusable agent harness and durable session/turn/step model.
- Built-in channels and session streaming.
- Durable waits for human input and tool workflows.
- Sandboxed compute, subagents, schedules and eval tooling.
- Managed run inspection and tracing.

Eve is not a replacement for Vercel Workflow durability: it uses Workflow SDK underneath. Its main value is the higher-level agent harness and built-in agent product surfaces.

## Compatibility and architectural constraints

1. **Runtime version:** The current Vercel `ox` project is configured for Node.js 22.x and the repository engine floor is Node 20.11. The current Eve-on-Vercel documentation lists Node.js 24 or later as a prerequisite. Do not add Eve to the existing application until Node 24 compatibility is established and a Preview build is verified.
2. **Existing harness:** OX already has a custom agent gateway, run lifecycle, tool registry, immutable checkpoints, cancellation, approvals, audit, trace propagation and bounded action adapters. Replacing these wholesale with Eve would duplicate or bypass existing policy boundaries.
3. **System of record:** Eve's built-in session state or file-memory provider must not become authoritative for OX workspaces, automation versions, approvals, action state or audit history. OX PostgreSQL remains authoritative.
4. **Side effects:** Eve's tool approval feature is not a substitute for OX's server-side action authorization, requester/approver separation, immutable input binding, idempotency and audit transaction. All consequential actions must continue through OX adapters.
5. **Compute and integrations:** Eve's sandbox, Blob, Connect and Daemons introduce additional platform dependencies and operational surfaces. Adopt them only for a demonstrated use case, with explicit credential, egress, retention and cost controls.
6. **Deployment status:** The connected Vercel account currently exposes the `ox` project, not a separately configured Eve project. The existing Preview deployment protection and Node setting are independent of whether the Eve framework is integrated.

## Decision

**Do not replace the current OX Workflow SDK runtime with Eve now.** Keep Workflow SDK as the current durable execution engine and retain the existing OX PostgreSQL ledgers and policy enforcement.

Reconsider Eve as an optional agent-harness adapter only after:

- An OX-owned runtime port has a narrow contract for starting/resuming a run, cancellation, event delivery and trace context.
- A Node 24 Preview build succeeds without changing Production settings.
- A proof of concept maps Eve sessions to existing OX run IDs and persists OX checkpoints, approvals, tool effects and audit records without creating a competing source of truth.
- Tests prove tenant isolation, duplicate/replay behavior, process interruption, stale-worker fencing, cancellation, approval binding and recovery across deployment changes.
- The operational cost and dependencies of Sandbox, Blob, Daemons and Connect are justified by a concrete OX use case.

Cloudflare Agents/Workflows remains a separate, unevaluated alternative and should be compared against the same OX runtime-port contract before adoption.

## References

- [Eve on Vercel](https://vercel.com/docs/frameworks/agents/eve)
- [Eve execution model and durability](https://github.com/vercel/eve/blob/main/docs/concepts/execution-model-and-durability.mdx)
- [Introducing Eve 1.0](https://vercel.com/blog/eve-is-now-generally-available)
- [Vercel Workflow SDK](https://vercel.com/docs/workflows)
