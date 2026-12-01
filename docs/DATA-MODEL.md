# Data model

All tenant-owned entities are scoped to a workspace. IDs are opaque identifiers. Timestamps are UTC; schedules additionally retain an IANA timezone.

## Identity and tenancy

- `users`: authenticated principals.
- `workspaces`: tenant boundary and owner.
- `workspace_members`: user membership and role.
- `workspace_settings`: timezone, locale and workspace defaults.

A user can belong to multiple workspaces. The active workspace is selected by the session/client, but every server operation verifies membership.

## Brand and accounts

- `brand_profiles`: name, description, audience, niche, voice, content pillars, exclusions, style guide and version.
- `social_accounts`: provider, external account identifier, handle, display name, capabilities and connection status.
- `integration_credentials`: encrypted token material or a reference to an external secret vault. Never store plaintext tokens.

## Research

- `research_sources`: source type, provider, URL/query, selected subreddit/user/list/topic scope, polling policy, enabled state and workspace owner.
- `source_documents`: canonical URL, source identity, title, published/retrieved timestamps, normalized body or excerpt, content hash and metadata.
- `research_jobs`: one-time/recurring schedule, timezone, configuration and lifecycle.
- `research_runs`: execution status, query snapshot, summary, timing and errors.
- `research_findings`: normalized claim/finding, relevance, confidence, evidence links and run reference.

## Content and approval

- `content_drafts`: brand, platform, account, source research, body, media, lifecycle status, revision and generation metadata.
- `content_variants`: one platform-specific variant per target account/platform.
- `content_approvals`: reviewer, decision, approved revision/hash, comment and timestamp.
- `publishing_jobs`: approved draft reference, target account, idempotency key, schedule, attempts and provider response metadata.
- `published_posts`: provider post ID, canonical URL, publication timestamp and last sync state.

## Agent and activity

- `agent_conversations`, `agent_messages`, `agent_message_queue`: durable conversation and execution history.
- `workspace_agent_conversations`, `workspace_agent_messages`: workspace-scoped conversation and message history.
- `workspace_agent_runs`, `workspace_agent_run_events`: idempotent run state and ordered progress events.
- `workspace_agent_outbox`: transactional dispatch intent, claimed and completed by a future worker.
- `scheduled_tasks`: recurring definitions and execution occurrences.
- `activity_events`: normalized account, research, content, approval and publishing events.

## Important invariants

1. Every tenant-owned table has `workspace_id NOT NULL` and an index beginning with it.
2. Foreign keys include workspace consistency where practical (composite keys or repository validation).
3. A draft cannot transition to `scheduled` without a current approval record.
4. Approval is tied to a content revision/hash; changing the content invalidates it.
5. A publishing job is unique by idempotency key.
6. A source document is deduplicated by workspace and canonical URL/content hash.
7. Credentials are never returned from API serializers.
8. A user cannot reference an account, source, draft or run from another workspace.
9. Agent context construction filters by workspace before loading any preferences or memories.

See `packages/data/migrations` once the persistence package is implemented.


## Authentication storage

Better Auth owns the following PostgreSQL tables:
- user: text primary key, display name, unique email, email verification state and timestamps.
- session: opaque session ID, unique session token, expiry and user-agent/IP metadata.
- account: provider account identity and credential metadata; passwords are managed by Better Auth.
- verification: verification tokens and expiry.
- rate_limit: database-backed authentication rate-limit counters.

OX uses text user IDs for all identity foreign keys. Workspace IDs and tenant-owned record IDs use PostgreSQL BIGINT. The first authenticated visit provisions one personal workspace and an owner membership. A partial unique index prevents more than one personal workspace per owner while leaving room for team workspaces.

The current Drizzle schema is in apps/web/lib/db/schema.ts; ordered SQL migrations are in packages/data/migrations.

## Editorial data

- brand_profiles stores versioned workspace editorial context: niche, audience, voice, content pillars, prohibited topics and style rules. A partial unique index permits one default brand profile per workspace.
- content_drafts stores the current mutable draft revision and approval state.
- content_revisions stores immutable snapshots keyed by draft and revision number. Editing uses an expected revision and creates a new snapshot; approvals point to the exact revision approved.
- content_approvals records reviewer, decision, revision and timestamp.
- activity_events records workspace-scoped actor and entity events.

## Durable agent execution increment

New application-facing agent persistence uses `workspace_agent_*` tables rather than the legacy owner/principal-oriented tables. Conversation, message, run, event and outbox rows all carry `workspace_id`; application queries also constrain both workspace and conversation/run identifiers. Message submission creates the run, initial event and outbox record in one database transaction. An `Idempotency-Key` is required so client retries return the existing run instead of creating another user message or dispatch request.

The outbox is only a durable dispatch boundary at this stage. A worker, model provider, tool authorization layer, cancellation handling and live event streaming are not yet implemented. The API reports the run as queued; it does not claim that an agent has executed it.
