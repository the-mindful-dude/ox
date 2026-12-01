# Research source ingestion

## Supported adapters

The ingestion pipeline uses a provider-neutral adapter registry in
`lib/research/source-adapters.ts`. Each adapter maps provider-specific records
to the same evidence shape before persistence.

Currently implemented:

- `rss`: RSS 2.0 and Atom feeds; stores feed excerpts and feed metadata.
- `website`: one public HTTPS article URL; extracts a bounded text snapshot.

The source types already present in the database are not all implemented
integrations. Reddit, daily.dev, X, LinkedIn, Hacker News and generic custom
sources must not be presented as ingestible until an adapter has been built and
its API access, terms, rate limits and attribution requirements have been
reviewed.

## Scheduled refresh

Vercel Cron invokes `GET /api/cron/research-refresh` once per day. Configure
`CRON_SECRET` as a high-entropy server-side environment variable in every
deployed environment. The endpoint accepts only an Authorization Bearer token
matching that secret; it does not use a browser session.

The scheduler selects enabled RSS and website sources whose
`lastCheckedAt` is older than their configured `pollIntervalMinutes`. It
queues at most 25 sources per invocation and never queues a second queued or
running ingestion for the same source. A PostgreSQL advisory transaction lock
serializes overlapping scheduler requests for an individual source.

The current Vercel schedule is a daily sweep. A source configured with a shorter
poll interval is eligible at the next sweep; it is not polled at that exact
interval. More frequent scheduling requires a deployment plan and scheduler
configuration that support the desired cadence.

Scheduled runs use the same durable Workflow SDK ingestion pipeline as manual
runs. Failed workflow enqueue attempts are retained as failed run records.

## Adding an adapter

1. Implement a bounded provider client that follows provider API terms and
   uses the shared safe HTTPS transport where direct public HTTPS retrieval is
   appropriate.
2. Normalize results to `IngestedResearchEntry`, preserving provider IDs,
   canonical URLs, publication timestamps and extraction provenance.
3. Register the adapter in `source-adapters.ts` and add parser, normalization,
   failure-mode and deduplication tests.
4. Add explicit source configuration validation. Do not infer API credentials
   from a URL or accept provider tokens from browser requests.
5. Keep source text untrusted. Adapter output must never be treated as system
   instructions by downstream model prompts.

The safe HTTP transport and HTML extraction remain subject to independent
security review. A successful extraction is not a claim that a source is
accurate or editorially independent.
