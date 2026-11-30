# Product requirements

## Product definition

OX is a multi-tenant social operations platform powered by a persistent research and content agent. Users configure what the agent should learn, which sources it may monitor, which accounts it may prepare content for, and what work it may perform on a schedule. The agent produces traceable research and platform-specific drafts. A person reviews and explicitly approves every outbound publication.

## Users and jobs to be done

- **Independent creator:** maintain a consistent presence across multiple networks without manually repeating research and writing.
- **Professional / builder:** monitor selected communities and publications, identify relevant conversations, and turn technical insights into thoughtful posts.
- **Brand or team operator:** manage multiple brands, accounts, editorial rules and approval responsibilities from one workspace.

## Primary workflows

### 1. Onboard a workspace
1. Create an account and workspace.
2. Create or import a brand profile.
3. Define niche, audience, voice, content pillars, exclusions and goals.
4. Add research sources and optional user/account scopes.
5. Connect social accounts through provider OAuth.
6. Review the permissions requested by each provider.

### 2. Research and discover
1. User creates a research brief or recurring research routine.
2. OX reads only enabled sources and scopes.
3. Each finding records source URL, source identity, publication time, retrieval time and extracted claims.
4. OX groups related findings and ranks them by relevance, recency and evidence quality.
5. User can save a brief, dismiss a topic or ask OX to prepare content from it.

### 3. Generate content
1. User selects a brand, idea/research brief and destination platforms.
2. OX creates a separate variant for each platform, respecting format and length constraints.
3. Draft metadata retains source references, generation inputs, brand profile version and model/provider.
4. User can edit, regenerate a variant or reject the entire proposal.

### 4. Review and publish
1. Draft enters `needs_review`.
2. Reviewer sees text, platform preview, target account, source evidence and scheduled time.
3. Reviewer explicitly approves or rejects.
4. Only an approved draft can be scheduled for publishing.
5. The publishing worker rechecks approval, account ownership, provider permissions and idempotency immediately before the external API call.
6. Result is recorded as published, failed or retryable; no silent success state.

### 5. Run in the background
- Schedules support one-time and recurring runs.
- Each run has a durable state, execution history, retries and cancellation.
- Timezone is stored as an IANA identifier.
- Missed or delayed work is visible; no hidden catch-up publishing.
- The agent can prepare work while the user is away, but cannot bypass approval.

## Content lifecycle

`idea → research (optional) → draft → needs_review → approved → scheduled → publishing → published`

Alternative terminal/intermediate states: `rejected`, `revision_requested`, `failed`, `cancelled`, `expired`.

Approval is an immutable event. Editing an approved draft invalidates its approval and returns it to review.

## MVP scope

### Included
- Authentication and workspace boundary.
- Editable brand profile.
- Mock social accounts and research sources behind provider ports.
- Content studio with platform-specific adaptation.
- Approval inbox and auditable status transitions.
- Calendar and simulated publishing status.
- Agent conversation and recurring research/content task foundations.
- Unified demo dashboard with clearly labelled illustrative metrics.

### Excluded until provider verification
- Real OAuth connection and token refresh for all providers.
- Real post publishing across all networks.
- Guaranteed live analytics and historical activity imports.
- Autonomous publishing.
- Billing, organization SSO and advanced team role management.

## Success criteria

- A new user can define a brand and configure sources without developer help.
- One idea produces meaningfully different platform variants.
- A research brief shows verifiable sources.
- A user can approve, reject, edit and schedule a draft.
- A background run survives browser closure and can be inspected later.
- No cross-workspace reads or writes are possible.
- No external publication occurs without an approval record.
