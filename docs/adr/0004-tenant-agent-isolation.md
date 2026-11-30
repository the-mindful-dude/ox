# ADR 0004: Tenant-facing agent isolation

- Status: Accepted
- Date: 2026-11-30

## Context

OX is a multi-user product. Agent runtimes can execute tools and retain conversation context, which creates a high-impact cross-tenant data risk if global owner tools or shared memory are exposed to ordinary workspace conversations.

## Decision

Tenant-facing conversations use a server-assigned restricted agent surface. Tool catalogs are filtered by surface and the executor independently enforces authorization. Unrestricted SQL, shared owner memory, cross-thread tools and account mutation tools are excluded from tenant-facing surfaces. Conversation ownership is verified server-side. Workspace preferences and memories must be loaded from workspace-scoped records.

## Consequences

- A prompt or client-supplied conversation ID cannot grant capabilities.
- Owner/admin operations remain separate from tenant-facing chat.
- New tools require explicit authorization, workspace scoping and tests.
- Agent runtime code must treat public source content as untrusted input.
