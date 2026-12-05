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
- An ordered escalation chain of up to 10 stages.
- Each stage's delay, minimum severity, and recipient: current assignee, workspace admins, workspace owners, a specific workspace member, an on-call rotation, or all owners of services linked to the incident's monitor. Service-owner stages notify every distinct linked service owner; if no linked service has an owner, they fall back to workspace admins. The executed escalation record snapshots the complete recipient list.
- Whether escalation is enabled.

### On-call rotations

Owners/admins can configure up to 20 active workspace rotations. Each rotation has an ordered roster of 1–50 current workspace members, a start timestamp and a repeating handoff interval from 60 minutes to 7 days. The active recipient is computed deterministically from elapsed intervals since the start timestamp; roster order determines the handoff sequence. Removing a workspace member automatically removes that member from rotation rosters through a composite membership foreign key. If a rotation is disabled, has no members, or has not started yet, an escalation stage falls back to workspace admins. Escalation execution snapshots the selected rotation and complete resolved recipient list for audit history.

New incidents receive an acknowledgement deadline from the workspace policy. When an open incident passes that deadline, OX writes an overdue timeline/activity event and notifies its assignee; unassigned incidents notify workspace owners/admins. Escalation stages execute once per incident and stage, in order, while the incident remains open and its severity meets the configured threshold. Stage execution is persisted under a unique incident/stage key to prevent duplicate escalation on worker retries. A specific member recipient is revalidated against workspace membership when the policy is saved and again when delivery recipients are resolved.

## External notification destinations

Workspace owners/admins can configure up to 20 active destinations per workspace:

| Adapter | Configuration |
|---|---|
| Signed webhook | Public HTTPS URL; OX generates a signing secret and shows it once |
| Slack | Slack incoming webhook URL on `hooks.slack.com` |
| Discord | Discord webhook URL on the official Discord webhook host |
| Email | Resend API key, verified sender address and recipient address |
| SMS | Twilio Account SID, auth token and E.164 sender/recipient numbers |
| Custom HTTPS | Public HTTPS URL and optional bearer token |

Destination URLs and credentials are encrypted together using the existing AES-256-GCM credential vault and destination-specific authenticated associated data. Only the destination hostname/origin is stored in the queryable endpoint field; full URL paths, query strings and credentials are not returned by the management API. Secrets are never included in delivery history.

Each destination can be enabled, paused or disabled. Incident event filters are stored per destination. A test action queues a test delivery through the same durable worker as production events (limited to three test sends per destination per minute). OX-generated webhook signing secrets can be rotated; the replacement secret is shown once. Provider-managed credentials are replaced by creating a new destination. The UI shows recent attempts and permits owners/admins to replay dead-lettered deliveries or cancel queued/retrying deliveries.

### Delivery security

- HTTPS only, standard port 443, no URL credentials, IP literals, localhost or local hostnames.
- DNS answers are resolved before delivery; if any answer is private, reserved, loopback, link-local or otherwise blocked, the destination is rejected for that attempt.
- The request is pinned to the validated address to mitigate DNS rebinding.
- TLS certificate verification remains enabled; redirects are not followed.
- Requests have a five-second deadline and bounded response excerpt.
- Signed webhooks use HMAC-SHA256 over `timestamp + "." + raw JSON body`, with `X-OX-Timestamp`, `X-OX-Signature`, `X-OX-Event` and `X-OX-Delivery` headers.
- Slack/Discord payloads are formatted for their incoming webhook APIs. Resend email and Twilio SMS requests use fixed provider API hosts rather than arbitrary user-supplied URLs.
- Custom HTTPS destinations are subject to the same DNS/IP/TLS protections as built-in webhook adapters.

### Durable delivery

Deliveries are inserted in the same transaction as incident lifecycle/escalation events. A worker claims due rows with `SKIP LOCKED`, uses claim tokens to fence completion, retries transient failures with bounded exponential backoff (30 seconds to 6 hours), and dead-letters permanent failures or exhausted attempts. Owners/admins can replay a dead-lettered row; each replay starts a fresh bounded attempt budget. A test delivery uses the same queue and adapter path. Delivery semantics are **at least once**: a worker crash after a provider accepts a request but before OX records success can result in a retry. Signed webhooks therefore include a stable `X-OX-Delivery` identifier across retries so receivers can deduplicate. Chat, email and SMS providers may also receive a duplicate in that failure window.

## Timeline and notifications

Every incident stores a workspace-scoped event timeline. Opening, acknowledgement-overdue, escalation and recovery create activity events and personal inbox notifications for recipients whose monitoring notifications are enabled. Assignment and manual resolution record the acting user. The **Monitor incidents** notification preference is independent of general workspace/system notifications; disabling it affects inbox delivery only, not incident records or audit activity. External destination delivery is governed by destination enablement and event filters, independently of inbox preferences.

## Permissions

- Workspace members can acknowledge an open incident.
- Owners/admins can assign or unassign incidents, change escalation policy, manage destinations and replay/cancel deliveries.
- Owners, admins and editors can manually resolve an incident.
- Every mutation is same-origin protected, authenticated and workspace-scoped.
- Assignment and escalation targets are validated against current workspace membership.
- Incident and timeline reads are restricted to the selected workspace. The database enforces workspace consistency on incident, event and delivery foreign keys.

## Operational notes

The worker evaluates acknowledgement deadlines, escalation and outbound deliveries when it runs. The current Vercel Hobby-compatible cron is daily; configured sub-daily intervals need an external scheduler. Deadlines are therefore operational targets, not real-time guarantees. Resend and Twilio require the workspace to supply its own provider credentials and bear provider charges. OX does not provision those accounts or credentials. Provider delivery can be delayed by worker cadence, provider rate limits or transient network errors. This incident register is not a real-time paging/SLA system.

## Runbooks, maintenance and alert correlation

Owners/admins can create workspace runbooks with severity and optional automation scope. The most specific enabled runbook matching an incident is snapshotted onto the incident at creation; later edits or disabling a runbook do not rewrite an existing incident's operational instructions. Runbook content is bounded Markdown. Raw HTML tags are stripped before storage; Markdown remains content only and is never executed.

Maintenance windows are explicit, one-time intervals entered in the operator's local datetime input and stored as UTC instants, with a maximum duration of 30 days. A window can apply to one automation or the whole workspace and independently suppress inbox/external notifications and escalation. Monitoring probes, health history, incident creation, occurrence counts and recovery continue during a window. Alert suppression rules can additionally scope by automation and severity. Both types have an enable/disable control and are workspace-audited. When overlapping rules exist, any matching active rule suppresses the corresponding side effect; disabling one rule does not override another active rule.

Active incidents are correlated as a group when their normalized titles match within a 15-minute window in the same workspace. Correlation is additive: it does not merge incident records, alter ownership, combine timelines or suppress independent recovery. The group is a navigation/triage hint, not a root-cause assertion. Correlation never crosses workspace boundaries.

One-time windows remain supported. Recurring schedules support daily, selected-weekday, and monthly calendar recurrence in an IANA timezone. Monthly patterns include a fixed day-of-month (with an explicit skip-or-last-day policy for short months), the last day of the month, or an ordinal weekday such as the last Friday. A 1–12 month interval is anchored to the schedule start month. All schedules retain local wall-clock start time, duration, start date and optional end date. A materializer persists upcoming occurrences 45 days ahead with a unique schedule/date key; notification and escalation suppression evaluate those persisted occurrences, so a missed worker invocation does not erase an already materialized maintenance interval. The materializer runs with the automation worker. Nonexistent spring-forward local times are skipped; ambiguous fall-back times resolve to the earlier instant. Duration is elapsed minutes from the resolved start instant. Recurring schedules are capped at 100 per workspace. Materialized occurrence rows older than 90 days are pruned in bounded batches because they are execution records, not the canonical schedule definition. The daily Vercel Hobby cadence still limits when new occurrences are materialized and when suppression takes effect; use the authenticated external worker endpoint for higher-frequency execution.

## Operational analytics

The Incidents section includes 7-, 30- and 90-day operational analytics. Workspace metrics include incident volume, monitor observations, open/acknowledged/resolved counts, mean time to acknowledge (MTTA), mean time to resolve (MTTR), acknowledgement-SLA compliance and overdue acknowledgements. Monitor-level service signals include HTTP availability (responses below 500 divided by recorded probes), configured-condition health, 5xx rate, mean/p50/p95 probe latency, incident load and per-monitor MTTR/SLA. These are observational metrics from recorded checks and incident timestamps, not contractual availability SLAs; history retention bounds the available lookback.

Correlation first uses a normalized public monitor target hostname when present, allowing HTTP, DNS and TLS alerts for the same host to be grouped across monitor types. Incidents without a target hostname fall back to normalized titles. Groups are workspace-scoped and limited to active incidents whose first observation is within 15 minutes. Group membership is surfaced in each incident's related-incidents panel and timeline; it never merges records or claims a causal relationship.


## Service-level objectives and error budgets

Workspace owners/admins can define up to 30 SLOs against active HTTP endpoint monitors. Each definition specifies an availability or latency SLI, a 90–99.99% objective, a 7/30/90-day rolling window, warning/critical error-budget consumption thresholds, and whether scheduled maintenance intervals are excluded from the SLI calculation. Latency objectives additionally specify a 50–30,000 ms good-check threshold. Definitions can be edited, paused and re-enabled.

SLO accounting is **event-based**, using the recorded HTTP monitor history retained by OX. A good availability sample is an HTTP response with a status from 100–499; client errors count as reachable service responses, while 5xx responses and failed probes consume the availability budget. A good latency sample must be a 2xx–3xx response that also meets the configured latency bound. These SLI definitions are independent of content-match and custom monitor conditions, so an unrelated content alert does not incorrectly consume a latency or availability budget. The observed SLI is good samples divided by all eligible samples. Short-window burn-rate samples use the same SLI-specific good-event rules. Error-budget consumption is failed samples divided by the number of failures allowed by the objective over that same sample set; consumption can exceed 100% after the budget is exhausted. OX waits for at least five eligible samples before assigning a budget state, and reports no data below that threshold.

Fast burn is calculated from the latest hour (14x threshold by default, at least five samples); slow burn uses the latest six hours (6x threshold by default, at least 20 samples). Budget warning/critical/exhausted and burn-state transitions are persisted in a workspace-scoped SLO event ledger, written to activity history, delivered to inbox recipients who allow monitor notifications, and optionally enqueued to the configured external destinations. Alerts are emitted on state transitions rather than every worker invocation.

These SLOs are measurement objectives, not contractual SLAs. They are based on discrete probe samples rather than continuous wall-clock availability; the result depends on probe cadence and data retention. The current Vercel Hobby worker still runs daily, so 1-hour/6-hour burn transitions can be missed unless the authenticated worker endpoint is invoked by a suitably frequent external scheduler. No scheduler is provisioned by this branch. When **exclude scheduled maintenance** is enabled, samples whose timestamps overlap an enabled one-time or materialized recurring maintenance interval are omitted from SLI and budget calculations; raw probe history and incident records remain unchanged.

## Service catalog and dependency map

The workspace service catalog models named services independently from monitors. A service can be linked to multiple monitor automations; a monitor can be associated with multiple services where appropriate. Relationships are workspace-scoped and enforced with composite foreign keys.

Dependencies are directed: **A depends on B** means an outage in B may affect A. Supported labels describe dependency semantics (depends on, calls, hosted on, data from). The API rejects self-links and any edge that would introduce a directed cycle. Impact traversal reports transitive dependents in deterministic order. It does not automatically declare every dependent service down: incident impact is a candidate impact set that operators must verify.

Service records include a criticality tier and optional workspace-member owner. The Incidents workspace combines the incident register, service catalog/dependency map and operational analytics. Active incident counts are derived from linked monitor automations; no health state is fabricated for services without monitor coverage. Services without linked monitors are explicitly shown as unmonitored.

All service, monitor-link and dependency reads/writes are scoped to the selected workspace. Only owners and admins can mutate the catalog; member access is read-only. Deleting a service removes only its catalog relationships, never the underlying automation or incident history.

### Service ownership and health rollups

Service owners must be current members of the same workspace. The database validates this invariant on insert/update and clears ownership when membership is removed. The API exposes only workspace members as assignment choices.

Service health is a derived operational summary, not a synthetic monitor result:
- **Healthy**: all active supported HTTP, DNS and TLS linked monitors have a recent successful observation.
- **Failing**: at least one active supported HTTP, DNS or TLS linked monitor has a recent failed condition or probe error.
- **Stale**: no current failure is known, but one or more active supported monitors have no observation or have exceeded twice their configured interval.
- **Unknown**: no active supported HTTP, DNS or TLS monitor coverage exists. Other monitor types remain visible in coverage but do not currently contribute to this health rollup.

A failure takes precedence over stale data. Paused and draft monitors are not treated as active coverage. The service response includes per-category monitor counts so operators can see why a rollup has its current state. The current monitor state table is shared by HTTP, DNS and TLS probes; this rollup does not invent status for unsupported monitor types.

## Service ownership and incident impact context

Each incident is associated with services through the monitor-to-service catalog links. The incident register shows directly affected services with their criticality and assigned service owner. It also traverses the workspace dependency graph to show downstream services that may be affected.

Downstream entries are explicitly labeled as **potential impact**, not confirmed outages. Dependency relationships describe topology; they do not prove that a dependency failure caused a downstream incident. Each monitor incident remains an independent record, and service ownership does not automatically reassign incident ownership.

Service impact is derived at read time from the current service catalog. Historical incident records and timelines are not rewritten when service links, owners or dependencies change. The affected-service view is therefore current operational context, not a historical snapshot of topology at incident creation.
