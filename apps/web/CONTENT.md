# Content authoring and revision policy

## Current model
OX stores one platform-specific body per content draft. Each successful edit increments the draft revision and appends an immutable `content_revisions` record. Approvals bind to a specific revision; changing the body invalidates the current approval and returns the draft to review.

The revision history UI can copy any earlier body into the editor. Saving that body creates a new revision; historical rows are never rewritten.

## Platform preflight

The same server-side validator is used when drafts are created or edited and immediately before provider delivery.

| Platform | Authoring cap | Delivery status |
| --- | ---: | --- |
| X | 280 Unicode code points (authoring cap) | Text posts implemented |
| LinkedIn | 3,000 Unicode code points | Text-only member posts implemented |
| Facebook Page | 20,000 code points (workspace cap) | Draft-only; no adapter |
| daily.dev | 20,000 code points (workspace cap) | Draft-only; no adapter |

X uses weighted character accounting, including URL and Unicode handling. The local 280-code-point cap is not an exact replica of X's weighted algorithm. Emoji, CJK text and URLs may be counted differently, so the provider may still reject a draft that passes local preflight. The provider API remains authoritative and may still reject a post. LinkedIn media and organization-page publishing are not implemented. Facebook Page and daily.dev drafts are labelled draft-only.

## Safety boundaries
- Platform validation is performed on the server; client counters are advisory.
- Publishing revalidates content before credentials are used and again at the provider adapter boundary.
- A revision change invalidates approval; approval and scheduling remain separate operations.
- AI-assisted regeneration is not implemented. Future regeneration must retain provider/model provenance and save as a new revision only after explicit user action.
- Shared content ideas with multiple platform variants are not implemented; each draft currently targets one platform.


## Activity timeline and notifications

- `activity_events` remains the canonical append-only workspace activity stream.
- `GET /api/activity` returns workspace-scoped records in descending ID order, with cursor pagination (up to 50 records) and category filters for content, publishing, agent and research. Research filters include saved-brief creation, updates and generated synthesis events.
- `workspace_notifications` stores per-user inbox state and references the source activity event. The source event is never copied into mutable notification payload fields.
- Migration 0018 installs an after-insert trigger that fans out selected actionable lifecycle events to workspace members. Fan-out is idempotent on (user, activity event).
- User-authored approval/rejection/scheduling events do not notify the actor; other workspace members are notified. Agent/research terminal events notify the requesting actor as well, so long-running work can be followed in personal workspaces. System-generated publishing outcomes notify workspace members.
- `GET /api/notifications` returns the authenticated user latest 30 inbox items and unread count. `PATCH /api/notifications` marks one item or all items read, always scoped by authenticated user and workspace.
- The top-bar bell polls the inbox every 30 seconds. The Activity section supports category filtering and cursor-based loading of older events.
- Push/email delivery, user-configurable notification preferences, retention cleanup and a live multi-user workspace switcher are not implemented.


## Live workspace overview

- `GET /api/workspace/overview` returns database-backed connected-account, recent-research, review-queue, confirmed-publishing and active-agent-run counts.
- The seven-day activity series is grouped by the configured workspace timezone and counts persisted `activity_events`, not illustrative or client-generated values.
- Published totals use confirmed `published_posts` records only; queued or uncertain jobs are not counted as published.
- Research signal totals use retained research items fetched in the preceding seven days.

## Publishing outcome reconciliation

- `POST /api/publishing/jobs/{jobId}/reconcile` is restricted to workspace owners/admins and requires an `Idempotency-Key` request header (8–128 characters using letters, digits, `.`, `_`, `:`, or `-`).
- Reuse the same key for retries of the same operator decision. The server fingerprints the normalized decision, note and provider identity; an exact retry by the same actor returns the persisted result with `replayed: true`.
- Reusing a key with a different actor or request payload returns `409`. A partial unique index prevents duplicate reconciliation audit records for the same workspace/job/key.
- Reconciliation locks the current uncertain attempt ledger row and commits the attempt, job, draft and audit changes in one transaction. Missing or already-settled attempt evidence is rejected without changing state.
