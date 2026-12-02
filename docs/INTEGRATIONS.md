# Integration and connector strategy

OX is an agentic operations platform. Connectors are not limited to social networks or research sources: they provide narrowly scoped access to the external systems that agents and automations are authorized to observe or act on. Social providers are one connector family among operational services, collaboration systems, data sources, support tools and developer platforms.

## Connector capability model

A connector represents an authenticated or public integration boundary. It may expose one or more independently permissioned capabilities:

- **Observe:** read records, events, metrics, documents or status.
- **Search:** locate relevant records or source material.
- **Monitor:** poll or subscribe to changes and emit normalized signals.
- **Create/update:** write an internal or external record with an explicit side-effect contract.
- **Notify:** deliver a message or notification to an authorized destination.
- **Verify:** inspect the outcome of a previous action.

Do not infer a capability from a successful OAuth login. Each connector must declare its supported operations, scopes, resource boundaries, rate limits, data freshness, retry semantics and revocation behavior.

The application layer consumes capability-specific ports. A connector adapter must not decide workspace authorization or approval policy. The OX application service checks the caller, workspace, connector grant and action policy before invoking the adapter.

### Connector families

- **Research and knowledge:** RSS, websites, approved APIs, document stores and knowledge repositories.
- **Social and publishing:** X, LinkedIn, Meta Pages and other networks, each with independent account, publishing and analytics capabilities.
- **Operations and infrastructure:** service health, monitoring APIs, incident systems, deployment systems and observability platforms.
- **Customer and community:** support platforms, feedback repositories, community sources and CRM systems.
- **Collaboration and productivity:** project trackers, calendars, messaging and task systems.
- **Developer ecosystem:** source control, CI/CD, package registries, issue trackers and documentation systems.

These families describe the intended connector ecosystem. A family is not considered available until specific adapters and permissions have been implemented and verified.

### Connector event intake

Connectors that produce events must:
1. Authenticate the provider callback or poll using a server-managed credential.
2. Validate provider identity, signature, timestamp and payload size where applicable.
3. Normalize the event into the OX signal envelope.
4. Attach trusted workspace and connector scope from the stored connection—not from event payload claims.
5. Apply replay protection and event deduplication.
6. Persist the signal before acknowledging successful receipt.
7. Dispatch matching automations through the durable outbox.

Connector payloads are untrusted input. They cannot supply OX roles, workspace membership, action permissions or system instructions.

## Provider contracts

Model provider capabilities explicitly. A social provider may support account discovery but not analytics or publishing. Do not assume all providers implement the same feature set.

Recommended ports:

- `SocialAccountProvider`: authorize, list accounts, inspect capabilities, disconnect.
- `SocialPublishingProvider`: validate draft, publish, fetch post, delete where supported.
- `SocialAnalyticsProvider`: fetch metrics with an explicit data window and freshness timestamp.
- `ResearchSourceProvider`: search, fetch document, enumerate supported scopes and normalize results.
- `AIContentProvider`: generate, adapt, classify and summarize with model metadata.

All provider responses are normalized into domain contracts and retain provider-specific metadata in a safe extension field.

## Initial provider matrix

| Provider | Research | Account inspection | Publishing | Notes |
|---|---|---|---|---|
| X | Search/access dependent | API permission dependent | API tier and scopes dependent | Verify current developer API access |
| LinkedIn | API/product dependent | OAuth scopes dependent | Member/Page permissions dependent | Publishing access is not implied by login |
| Facebook Pages | Graph API | Page scopes | Page publishing scopes | Requires Meta app review for some permissions |
| daily.dev | Public/API capabilities to verify | Integration dependent | Do not assume publishing API exists | Confirm official API contract before implementation |
| Reddit | Search/API or approved public access | User-specific access depends on OAuth | Not a publishing target in initial scope | Research source; respect Reddit API terms |
| RSS / websites | Public feed/page fetch | N/A | N/A | Respect robots, rate limits and copyright |

This matrix is a planning guide, not a claim that the integrations are already connected.

## Research-source policy

- User chooses a source and its scope (subreddit, username, publication, RSS URL, keyword, list).
- Store source provenance and retrieval time.
- Prefer official APIs and RSS feeds over brittle scraping.
- Respect rate limits, robots policies, authentication and platform terms.
- Do not bypass paywalls or access private communities without authorization.
- Store short excerpts and metadata where possible; avoid mirroring entire copyrighted articles.
- Support source pause, removal and per-source frequency settings.

## Mock adapters

Mocks implement the same interfaces as real providers and must:
- Use deterministic seeded responses.
- Return explicit `mode: "mock"` metadata.
- Simulate permission, rate-limit, network and provider errors.
- Never claim that an external post was actually published.
- Be replaceable through dependency injection.

## Integration delivery order

1. RSS and public website research.
2. Reddit research adapter using an approved API path.
3. daily.dev research adapter after official capability verification.
4. X account connection and publishing after access-tier review.
5. LinkedIn OAuth and publishing after product/permission review.
6. Meta Pages after app review and Page permissions.
7. Analytics synchronization after each provider's metrics contract is verified.
