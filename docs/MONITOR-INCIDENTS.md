# Monitor incidents

OX turns sustained monitor conditions into durable incidents. A check is an observation; a signal is a trigger event; an incident is the operator-facing lifecycle record.

## Lifecycle and ownership

- **Open** — the first unhealthy observation creates an incident.
- **Acknowledged** — a workspace member has accepted the alert.
- **Assigned** — owners/admins can assign an active incident to any current workspace member or return it to the unassigned queue.
- **Resolved** — an operator resolves it, or a subsequent healthy monitor observation automatically resolves it.
- If the same monitor becomes unhealthy after resolution, a new incident is created. This preserves the previous incident and its resolution history.

The active-incident partial unique index enforces one open/acknowledged incident per workspace, automation and monitor-condition fingerprint. Repeated failing observations update `last_seen_at`, `occurrence_count` and the latest bounded payload instead of creating duplicate incident rows.

## Severity and policy

- **Critical** — probe errors, HTTP status mismatches and expired TLS certificates.
- **Warning** — a successful probe that violates a configured condition, such as latency or a certificate nearing expiry.
- **Info** — healthy observations; these do not create incidents.

DNS record changes remain informational automation signals and do not create incidents by themselves. DNS lookup failures can create critical incidents.

Workspace owners/admins can configure:
- Acknowledgement SLA (5 minutes to 7 days).
- Escalation delay (5 minutes to 7 days).
- Minimum severity eligible for escalation.
- Whether staged escalation is enabled.

New incidents receive an acknowledgement deadline from the workspace policy. When an open incident passes that deadline, OX writes an overdue timeline/activity event and notifies its assignee; unassigned incidents notify workspace owners/admins. If the incident remains open through the escalation delay and meets the severity threshold, OX records a second escalation event and notifies workspace owners/admins. Each stage is idempotent and recorded once per incident.

## Timeline and notifications

Every incident stores a workspace-scoped event timeline. Opening, acknowledgement-overdue, escalation and recovery create activity events and personal inbox notifications for recipients whose monitoring notifications are enabled. Assignment and manual resolution record the acting user. The **Monitor incidents** notification preference is independent of general workspace/system notifications; disabling it affects inbox delivery only, not incident records or audit activity.

## Permissions

- Workspace members can acknowledge an open incident.
- Owners/admins can assign or unassign incidents and change escalation policy.
- Owners, admins and editors can manually resolve an incident.
- Every mutation is same-origin protected, authenticated and workspace-scoped; incident lifecycle mutations are performed under a row lock.
- Assignment targets are validated against current workspace membership.
- Incident and timeline reads are restricted to the selected workspace. The database enforces workspace consistency on incident and event foreign keys.

## Operational notes

The worker evaluates acknowledgement deadlines and escalation when it runs. The current Vercel Hobby-compatible cron is daily; configured sub-daily intervals need an external scheduler. Deadlines are therefore operational targets, not real-time guarantees. Notifications are currently in-app only; email, SMS, Slack and provider-specific paging adapters are not configured. This incident register is not a real-time paging/SLA system.
