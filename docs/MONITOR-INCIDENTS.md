# Monitor incidents

OX turns sustained monitor conditions into durable incidents. A check is an observation; a signal is a trigger event; an incident is the operator-facing lifecycle record.

## Lifecycle

- **Open** — the first unhealthy observation creates an incident.
- **Acknowledged** — a workspace member has accepted ownership of the alert.
- **Resolved** — an operator resolves it, or a subsequent healthy monitor observation automatically resolves it.
- If the same monitor becomes unhealthy after resolution, a new incident is created. This preserves the previous incident and its resolution history.

The active-incident partial unique index enforces one open/acknowledged incident per workspace, automation and monitor-condition fingerprint. Repeated failing observations update `last_seen_at`, `occurrence_count` and the latest bounded payload instead of creating duplicate incident rows.

## Severity

- **Critical** — probe errors, HTTP status mismatches and expired TLS certificates.
- **Warning** — a successful probe that violates a configured condition, such as latency or a certificate nearing expiry.
- **Info** — healthy observations; these do not create incidents.

DNS record changes remain informational automation signals and do not create incidents by themselves. DNS lookup failures can create critical incidents.

## Timeline and notifications

Every incident stores a workspace-scoped event timeline. Opening and recovery create activity events and personal inbox notifications for workspace members whose monitoring notifications are enabled. Acknowledgement and manual resolution record the acting user. Resolution notifications respect the same per-user monitoring preference.

The new **Monitor incidents** notification preference is independent of general workspace/system notifications. Disabling it affects inbox delivery only; incident records and audit activity remain persisted.

## Permissions

- Workspace members can acknowledge an open incident.
- Owners, admins and editors can manually resolve an incident.
- Every mutation is same-origin protected, authenticated, workspace-scoped and performed under a row lock.
- Incident and timeline reads are restricted to the selected workspace. The database enforces workspace consistency on incident and event foreign keys.

## Operational notes

Monitor checks still follow the configured worker cadence. The current Vercel Hobby-compatible cron is daily; configured sub-daily intervals need an external scheduler. Automatic recovery is therefore observed only when the next check runs. This incident register is an operational aid, not a real-time paging/SLA system. Email, SMS, Slack and provider-specific routing are not configured by this implementation.
