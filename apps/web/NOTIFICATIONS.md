# Notification preferences

OX records workspace changes in the append-only activity stream. Personal notification preferences control only whether actionable activity is fanned out into a user's inbox; they do not suppress or rewrite audit events.

## Categories

- `content`: content and approval lifecycle events
- `publishing`: scheduled delivery and provider outcomes
- `agent`: agent run terminal outcomes
- `research`: research ingestion and brief activity
- `system`: other workspace events

All categories default to enabled. Preferences are scoped by both workspace and user. The API is authenticated, same-origin protected for mutations, and accepts one strict category/boolean update at a time. Preference writes take a PostgreSQL `FOR KEY SHARE` lock on the current membership row in the same transaction as the upsert. This preserves durable preferences without allowing a write to race past member removal.

Migration `0019_workspace_notification_preferences.sql` adds the preference table and a database-level `BEFORE INSERT` guard on `workspace_notifications`. This keeps enforcement below the application fan-out trigger, so opted-out categories do not accumulate inbox rows. The activity audit stream remains unaffected.

The current inbox is in-app only. Email, push, digest scheduling, retention and cleanup are separate future work; no external notification delivery is claimed.

## Retention

A daily authenticated maintenance route deletes at most 500 read inbox rows older than 180 days per invocation. Unread notifications are retained. The linked `activity_events` audit records are not deleted by this job. If the batch limit is reached, the next daily invocation continues the cleanup; no exact-time execution guarantee is made on Vercel Hobby.
