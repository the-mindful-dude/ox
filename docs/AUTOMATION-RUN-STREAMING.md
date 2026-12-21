# Automation run live updates

## Transport

When an operator opens an automation's run history, the client opens an authenticated Server-Sent Events connection at `GET /api/automations/{automationId}/runs/stream`.

The route uses the same session and personal-workspace resolution as the run-history read endpoint. Every event query is constrained by both the authenticated workspace and the requested automation. Invalid IDs/cursors are rejected, and an automation outside the current workspace returns 404.

The initial `ready` event carries the latest event-table ID as the stream cursor. The client refreshes the existing run-history read model after that handshake. Later `run_event` notifications carry only the run ID, per-run sequence, event type and timestamp; raw event payloads are intentionally not streamed. The client refreshes the existing authorized read model on notification, so its output redaction and step/approval/checkpoint joins remain authoritative.

## Reconnect and resource bounds

SSE event IDs use the globally increasing run-event row ID. EventSource sends the last delivered ID on reconnect; the route resumes strictly after that cursor. The cursor is validated as a non-negative safe integer. A first connection starts at the current high-water mark and then streams new events, while the ready handshake triggers a fresh snapshot read to close the subscription/snapshot race.

A connection polls at a two-second interval, emits an eight-second comment heartbeat, and closes after 20 seconds. EventSource reconnects automatically and resumes from its last delivered ID. Polls are workspace/automation scoped, ordered by event ID and bounded to 100 rows. The workspace/cursor index supports incremental reads.

The stream is opened only while an operator has expanded run history. It does not create a worker, alter execution state or change event retention. The ordinary GET read model remains available when a stream cannot be established. Neon Preview verification of reconnect, authorization and UI refresh behavior remains a release gate.


## Dispatch lifecycle and trace context

Run history now preserves each available dispatch lifecycle timestamp as a separate timeline event: queue creation, claim acquisition, workflow handoff and dead-letter transition. Missing timestamps remain absent rather than being inferred from the current status. This makes retries and terminal failure easier to distinguish without suggesting that a dispatch handoff is equivalent to successful workflow completion.

Each run response also includes a compact trace context containing its signal, correlation and causation identifiers, dispatch record IDs, agent run ID and Workflow SDK run ID when available. The UI offers a copy action for this metadata so operators can correlate records across logs and durable stores. The trace context contains identifiers only; it does not expose signal payloads, step inputs, credentials, lease tokens or provider response bodies.


## Measured run lifecycle timings

The run trace includes durations derived from persisted timestamps: signal-to-queue delay, per-dispatch queue wait, claim-to-workflow-handoff time, agent execution duration and signal-to-finish end-to-end duration. A duration is reported only when both endpoint timestamps exist and the end is not earlier than the start. Missing or inconsistent timestamps remain unavailable; the read model does not infer a duration from current status or substitute the current time.

Dispatch durations are reported per dispatch record so retries remain distinguishable. These are individual observed intervals, not a throughput trend, percentile or service-level guarantee. The copied trace context includes the same measured timing values alongside correlation identifiers.
