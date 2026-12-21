# Automation schedules

OX supports one-time and recurring schedule triggers. Both are stored in the immutable automation-version snapshot and evaluated by the durable schedule worker. A due schedule creates a workspace-scoped signal and version-pinned dispatch in one transaction.

## One-time schedules

A one-time schedule stores an absolute UTC instant derived from the selected local wall-clock time and IANA timezone:

- The editor requires a future local date/time and a valid IANA timezone.
- Daylight-saving fall-back ambiguity resolves to the earlier occurrence of the repeated wall-clock time.
- A wall-clock time skipped by a spring-forward transition is rejected; OX does not silently shift it.
- `run_once` catches up on the next worker tick if the scheduled instant has passed.
- `skip` records an ignored `automation.schedule_missed` signal when lateness exceeds the configured grace period.
- A stable schedule key and the workspace/automation unique constraints ensure a one-time schedule cannot create duplicate dispatches across retries or concurrent ticks.

## Recurring schedules

Recurring schedules use five-field cron expressions and IANA timezone matching. Matching is performed against UTC instants, so repeated daylight-saving wall times remain distinct schedule slots and nonexistent wall times are naturally not matched.

- `latest_due_slot` queues only the latest due occurrence found in the bounded catch-up window.
- `skip` records the latest due occurrence as ignored when it is older than the configured grace period.
- Grace periods are bounded from one minute to seven days.
- Legacy snapshots containing only `expression` and `timezone` remain valid and retain the prior latest-due-slot behavior.

## Worker behavior and delivery guarantees

The schedule worker serializes evaluation per workspace/automation with a transaction-scoped advisory lock, rechecks active status and current version under a row lock, and persists the cursor, signal and dispatch transactionally. A first evaluation without a cursor looks back across a bounded seven-day window rather than only the previous minute; this allows daily worker ticks to catch the latest valid daily or weekly slot.

The worker cadence is still the configured deployment scheduler cadence. The current Vercel Hobby fallback is daily, so a schedule is not guaranteed to execute at its exact minute. Configure a higher-frequency external scheduler before promising punctual delivery. Catch-up policy controls what happens after a delayed tick; it does not change scheduler frequency.

PostgreSQL integration coverage exercises one-time due and not-yet-due behavior, stable duplicate suppression, ignored missed schedules, first-tick recurring catch-up and concurrent worker ticks. These tests verify transaction behavior against the CI PostgreSQL service; they do not prove a deployed scheduler's cadence.
