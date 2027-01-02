# OX delivery checklist

# OX v1 — Chat-first product reset and delivery plan

> **Current product direction:** OX v1 is a chat-first agent and researcher. The authenticated entry state centers on a premium prompt composer anchored near the bottom of the screen. Chat is the primary experience; the plus button exposes optional resources and configuration; a minimal tab layout keeps Chat, Work and Automations available. OX chooses authorized capabilities based on user intent, performs research and work, and presents rich structured artifacts. Background activity is visible through truthful event-driven ambient surfaces.
>
> This v1 section supersedes conflicting older product/UX assumptions in this checklist. Historical completed engineering work remains valid and must not be discarded. Existing backend capabilities are preserved and reorganized; this plan does not authorize a rewrite or removal of working features.
>
> **No product implementation is part of this documentation-planning change.** The linked issues define implementation work. All work remains on the existing dev branch; do not create feature branches.

## Phase V1.1 — Chat-first authenticated entry and durable conversation lifecycle

Issue: [#64 — Establish the chat-first authenticated entry and conversation lifecycle](https://github.com/the-mindful-dude/ox/issues/64)

- [x] Replace dashboard-first authenticated entry with a quiet chat-first state; retain the former workspace surface at `/workspace/legacy`.
- [x] Use `/workspace/c/[conversationId]` as the canonical conversation route and redirect the former `/workspace/chat` URLs.
- [x] Make the prompt composer the primary entry action, anchored near the bottom of the viewport with responsive safe-area spacing.
- [x] Submit the first prompt through the existing durable conversation/run APIs.
- [x] Transition to the canonical `/workspace/c/[conversationId]` route without duplicate/lost messages or duplicate runs; conversation creation and message submission use stable idempotency keys.
- [x] Restore conversation history and active run state after reload/navigation using the persisted conversation and run APIs.
- [x] Synchronize the mounted chat client with canonical conversation-route changes and fence late history/message/run responses so navigation cannot restore stale conversation state.
- [x] Replace the fixed 100-conversation history cap with workspace-scoped keyset pagination, validated opaque cursors, a matching database index and incremental history loading in the dialog; verify equal-timestamp ordering and cross-workspace isolation in PostgreSQL.
- [x] Preserve existing capabilities and route access during transition through the legacy workspace route.
- [x] Add editable first-prompt starters and browser-level coverage for prompt selection, conversation creation/navigation, reload restoration and narrow mobile layout; normalize conversation route bases for workspace and fixture routes (CI run #53340281365 passed migrations, typecheck, tests, production build and Playwright).

## Phase V1.2 — Premium composer and contextual plus menu

Issue: [#65 — Build the premium prompt composer and contextual plus menu](https://github.com/the-mindful-dude/ox/issues/65)

- [ ] Redesign the composer as a primary product surface with consistent geometry, typography, spacing, controls and interaction states.
- [x] Add keyboard-driven `/` shortcuts for supported local composer actions and `@` autocomplete for existing conversation mentions.
- [x] Resolve selected mentions to workspace-scoped persisted conversation excerpts for gateway runs, with bounded context and prompt-injection isolation.
- [x] Implement bounded multiline growth, Enter-to-send / Shift+Enter, and a single composer-level send/stop control driven by persisted run state.
- [x] Add text-file attachments for TXT, Markdown, CSV, JSON, YAML and XML with five-file, 256 KB-per-file, 512 KB-total and 12,000-character extraction bounds; content is included in the persisted user message.
- [x] Add durable workspace file storage for text, PDF and image attachments; enforce five files per upload, 5 MB per file, 20 MB per batch and 100 MB per workspace, validate text encodings and binary signatures, persist workspace-scoped file references with messages, and provide authenticated downloads and orphan cleanup.
- [x] Load workspace-scoped PNG, JPEG and WebP attachments into the agent runtime as bounded multimodal image inputs; preserve the upstream model's vision-capability boundary.
- [x] Expose explicit nullable image-input capability metadata in the gateway model catalog; enforce it in the server worker, use Vercel's provider-level `vision` routing filter, and reject unsupported or unknown Cloudflare models before constructing multimodal requests.
- [x] Cover explicit modality parsing, unsupported/unknown capability rejection and server-side catalog resolution with focused tests.
- [x] Verify persisted attachment byte counts, SHA-256 digests, filename/MIME agreement and binary signatures immediately before PDF extraction or image inference; reject corrupted stored content with focused regression tests.
- [x] Extract PDF text in the workspace-scoped agent runtime with PDF.js; enforce a 25-page and 30,000-character ceiling, isolate extracted text as untrusted input, and fail clearly for unsupported or non-extractable documents.
- [x] Add a grouped plus menu for attachments, integrations, capability inspection and agent model preferences; expose a role-aware capability catalog projected from the runtime tool registry without granting invocation authority; share explicit action classification and role authorization between catalog and runtime, with unknown roles failing closed. Research source selection remains deferred until the runtime defines a persisted source-context contract.
- [x] Reflect the current availability boundary; unsupported source/account selection is explicitly disabled and labelled unavailable.
- [x] Add a dedicated workspace agent-settings surface for model selection, autonomy and operating instructions; keep quick preferences in the composer and preserve the active conversation as the return destination.
- [ ] Route deeper account/security configuration to appropriate settings surfaces without losing conversation context.
- [ ] Add component and browser tests for keyboard, touch, menu, focus and viewport states.

## Phase V1.3 — Minimal contextual tabs and unified work surfaces

Issue: [#66 — Replace dashboard navigation with minimal contextual workspace tabs](https://github.com/the-mindful-dude/ox/issues/66)

- [ ] Keep tab-based navigation but reduce primary destinations to a minimal coherent set, proposed as Chat, Work and Automations.
- [ ] Make Chat the default and dominant destination.
- [ ] Consolidate research reports, evidence, drafts, approvals, calendar and delivery into contextual Work views and artifact details.
- [ ] Keep monitors, automation definitions and run history under Automations and contextual details.
- [ ] Move connections, source configuration and agent preferences into plus-menu/settings surfaces.
- [ ] Map every existing route and capability; preserve records, authorization and deep links.
- [ ] Add navigation/resource map and route migration tests.

## Phase V1.4 — Truthful ambient background activity

Issue: [#67 — Render truthful ambient execution activity in chat](https://github.com/the-mindful-dude/ox/issues/67)

- [ ] Define a typed activity projection over existing durable run/tool/research events.
- [ ] Render restrained translucent/blurred activity cards in a secondary chat layer.
- [ ] Animate cards only from actual operation state transitions.
- [ ] Represent queued, active, completed, failed, cancelled and approval-waiting states truthfully.
- [ ] Handle duplicate/out-of-order events, reconnect, reload and missing granular event data.
- [ ] Keep activity subordinate to conversation content and accessible without motion.
- [ ] Add browser coverage for progress, cancellation, failure, reconnection, reduced motion and responsive behavior.

## Phase V1.5 — Typed rich-response renderer and spatial artifact composition

Issue: [#68 — Introduce a typed rich-response renderer and spatial artifact canvas](https://github.com/the-mindful-dude/ox/issues/68)

- [ ] Define a versioned response envelope and allowlisted typed block registry.
- [ ] Prioritize a verified v1 set of prose, citations, evidence panels, tables, charts, reports and selected visual/interactive blocks.
- [ ] Support semantic placement hints for center, top, bottom and left, plus bounded scale/emphasis/grouping.
- [ ] Map placement to responsive layouts; never accept arbitrary model-provided coordinates or CSS.
- [ ] Validate payload schemas, sizes, nesting, URLs and component-specific bounds.
- [ ] Provide safe fallback for unsupported/invalid blocks.
- [ ] Ensure accessibility, keyboard navigation, reduced motion and provenance.
- [ ] Add visual regression tests for each supported composition and narrow screens.

## Phase V1.6 — Autonomous evidence-grounded research through chat

Issue: [#69 — Make OX a proactive, evidence-grounded researcher through chat](https://github.com/the-mindful-dude/ox/issues/69)

- [ ] Let users initiate research entirely through natural-language conversation.
- [ ] Build bounded research plans and ask clarifying questions only when necessary.
- [ ] Distinguish saved-evidence search, configured-source ingestion and live web discovery.
- [ ] Implement only verified/authorized source discovery and retrieval capabilities; do not describe RSS/site ingestion as general web search.
- [ ] Extract claims, preserve provenance, compare evidence and surface contradictions/gaps.
- [ ] Iterate within explicit time, token, request and source budgets.
- [ ] Produce rich evidence-linked reports directly in chat.
- [ ] Persist research records and artifacts automatically and link them to conversation/run.
- [ ] Support cancellation, resume and browser closure.
- [ ] Test citation binding, source integrity, prompt injection, malicious URLs, source failure, duplicate retrieval, budgets and tenant isolation.

## Phase V1.7 — Shared capability catalog, integrations and agent settings

Issue: [#70 — Unify agent capabilities, integrations and settings behind the composer](https://github.com/the-mindful-dude/ox/issues/70)

- [ ] Establish shared typed capability contracts for agent and automation execution.
- [x] Derive chat tool schemas and role authorization from the versioned automation action catalogue; expose action version, approval policy, idempotency policy and timeout metadata in capability discovery.
- [ ] Define action class, permissions, invocation modes, approval, idempotency, timeout/retry and audit behavior.
- [x] Expose approval-bound chat actions only as proposals; enforce persisted independent approval, current role/autonomy, action-version and exact-input binding before execution.
- [x] Persist chat tool approval requests with workspace/run/tool-call uniqueness, action-version and canonical input binding, reviewer identity, decision and bounded expiry; enforce immutable request identity and one-time decisions in PostgreSQL.
- [x] Connect approval-bound chat tool calls to durable request creation, gateway suspension, reviewer decisions and durable resumption inside the original workflow; execute only the exact approved action version and input.
- [x] Add bounded cron-driven expiry recovery, in-conversation review controls and a workspace approval queue with exact action-input disclosure and separation-of-duties enforcement.
- [x] Allow independent reviewers to attach an optional, bounded decision note to approval or rejection; persist the note with the immutable decision audit record.
- [x] Add PostgreSQL coverage for approval persistence, workspace isolation, separation of duties, competing reviewer decisions, immutable decisions, expiry and same-run resumption.
- [x] Add browser-level approval interaction tests for exact-input inspection, reviewer decisions, persisted decision notes and ordinary-member restrictions.
- [x] Add browser-level cancellation tests for active chat runs and approval-waiting runs, including cancellation-request acknowledgement, terminal-state UI recovery and duplicate-request prevention while the stop action is busy.
- [x] Honor the existing workspace reviewer role in chat approval authorization, approval-queue visibility and active-run review controls; retain owner/admin access and requester separation of duties.
- [x] Ensure the agent selects from the server-authorized capability set; project the same role and autonomy policy into model-visible tools and capability discovery, including approval proposals in Prepare mode and read-only visibility in Observe mode.
- [x] Enforce each versioned action contract's `allowedAutonomy` list in chat tool authorization, in addition to the workspace Observe/Prepare policy; expose Observe-mode restrictions in capability discovery.
- [x] Verify Prepare and Observe mode disclosures and effective capability states in the browser suite.
- [ ] Surface real integrations, resources, capabilities and agent settings through the plus menu.
- [x] Distinguish approval-proposable capabilities from role-restricted actions in capability discovery; show the independent-review gate and exact-input requirement without implying that approval-bound actions can execute immediately.
- [x] Persist workspace operating instructions and observe/prepare autonomy preferences; snapshot them into new runs, filter model-visible tools, and enforce role plus autonomy policy again at execution time.
- [x] Preserve model selection, autonomy and operating instructions outside transient popovers in a dedicated workspace settings page; retain composer quick preferences.
- [x] Move connected-account inspection, connect/disconnect controls, granted-scope visibility and credential expiry/revocation state into the durable workspace settings surface; keep token material server-side.
- [x] Revalidate owner/admin workspace membership inside the OAuth callback transaction before persisting a provider account or credential; lock the membership row against concurrent role changes.
- [x] Add an explicit database-constrained `reauthorization_required` social-account state; prevent further refresh attempts until the account is reconnected.
- [x] Complete verification of the implemented X/LinkedIn refresh-token lifecycle: encrypted token replacement, database-time leases, stale-lease fencing, retry/reauthorization classification, actor-attributed audit events, publishing preflight integration, PostgreSQL concurrency and workspace isolation (CI run #53011764677 passed all stages).
- [x] Harden OAuth token response parsing and scope interpretation: reject malformed access/refresh tokens, unsupported token types, malformed scopes and unreasonable expiry values; treat an explicitly empty provider scope grant as no permissions rather than falling back to requested scopes (migrations, typecheck, unit/PostgreSQL tests, production build and Playwright passed in CI run #53021784579).
- [x] Fence publishing-worker credential failure updates against the exact credential version observed before the provider call, so delayed failures cannot overwrite a reconnect or rotated credential; keep transient provider outages from forcing reauthorization and cover reconnect races, outage classification and active-versus-revoked credential ordering with PostgreSQL integration tests (CI run #53172266760 passed all stages).
- [x] Render connected-account management on the durable workspace settings page and prioritize active credentials over newer revoked records in the account read model (CI run #53172266760 passed all stages).
- [ ] Verify credential refresh and rotated-token behavior against provider-approved test accounts; confirm provider-specific refresh-token availability and expiry semantics before enabling production publishing.
- [ ] Move remaining workspace security and account controls into durable settings surfaces.
- [ ] Map current research, content, publishing, monitoring and incident capabilities without falsely enabling reserved actions.
- [ ] Test capability contracts, cross-workspace isolation, authorization, approval and replay behavior.

## Phase V1.8 — Public messaging aligned with v1

Issue: [#71 — Refresh public product messaging without redesigning the landing page](https://github.com/the-mindful-dude/ox/issues/71)

- [ ] Update landing-page copy to explain chat-first delegation, research, rich outputs and background work.
- [ ] Preserve the current landing page visual design, hero, layout, motion and visual identity.
- [ ] Align README and public product descriptions.
- [ ] Keep current implemented capabilities distinct from planned v1 capabilities.
- [ ] Verify copy changes do not introduce layout/accessibility regressions.

## Phase V1.9 — Modular boundaries and end-to-end verification

Issue: [#72 — Enforce modular frontend boundaries and verify the complete experience](https://github.com/the-mindful-dude/ox/issues/72)

- [ ] Keep route files as thin composition points.
- [ ] Separate conversation orchestration, message presentation, composer state, plus-menu resources, activity projection and artifact rendering.
- [ ] Keep research orchestration and business logic outside React components.
- [ ] Separate domain/application logic, persistence and provider adapters.
- [ ] Reuse shared capability contracts and avoid duplicated sources of truth.
- [ ] Avoid monolithic page/component files and responsibility creep.
- [ ] Run typecheck, lint/format, unit/integration tests and production build.
- [ ] Run browser tests and responsive visual review at mobile, tablet and desktop sizes.
- [ ] Verify keyboard, screen-reader, contrast and reduced-motion behavior.
- [ ] Re-verify existing agent, automation, research, approval, publishing and monitoring behavior.
- [ ] Do not deploy or create preview deployments as part of this phase.

## v1 completion gate

OX v1 is not complete because the new chat screen looks polished. It is complete only when a user can describe a meaningful task, OX can select authorized capabilities, perform and persist the work, communicate truthful progress, render an appropriate artifact, preserve evidence and provenance, request approval when required, and resume the conversation/run after interruption.

The visual experience, backend capability model, durable execution, security boundaries and research integrity must work as one system.

---


This checklist records implementation state. Do not mark an item complete because it is planned, mocked or represented in the UI.

## Phase 0 — Repository and interface foundation

- [x] GitHub repository is the source of truth; Floot is not part of the development workflow.
- [x] pnpm monorepo and shared domain/application package boundaries.
- [x] Initial SQL migrations and CI typecheck/test/build workflow.
- [x] Next.js App Router web application deployed to Vercel.
- [x] shadcn/ui component foundation using Radix primitives, CVA and shared class utility.
- [x] Reusable Button, Card, Badge, Input, Textarea, Select, ScrollArea, Separator, Avatar, DropdownMenu, Tabs, Dialog and Tooltip components.
- [x] Shared design tokens with near-black void dark mode and consistent lilac accent.
- [x] Rebuild the public landing page as a premium product narrative with responsive liquid-glass navigation, grouped hover/focus menus, product-interface storytelling, distinct application sections, governance messaging, textured surfaces and reduced-motion-aware scroll/interaction animation.
- [x] Rebuilt responsive workspace shell and core preview pages.
- [ ] Generate and commit a pnpm lockfile; make CI use frozen installs.
- [ ] Add component tests and Playwright smoke tests for navigation, theme, source editing and approval interactions.
- [x] Add focused unit coverage for workspace name normalization and URL-safe slug generation.
- [ ] Verify desktop, tablet and mobile layouts and accessibility with an actual browser session.
- [ ] Confirm Vercel project root, install command and build settings are correct for the monorepo.

## Phase 1 — Identity, workspace and persistence

- [x] Select Better Auth and document the authentication threat model.
- [x] Implement Better Auth sign-in/sign-up/sign-out, persistent sessions and protected server routes.
- [x] Harden canonical OAuth origins: Preview requires VERCEL_BRANCH_URL, production uses its configured canonical origin, and per-deployment VERCEL_URL is excluded from trusted origins.
- [x] Validate additional trusted origins as HTTPS origins only; reject paths, fragments, credentials and malformed values.
- [x] Restrict browser OAuth redirects to the exact HTTPS GitHub authorization endpoint and avoid reflecting provider error messages.
- [x] Add unit coverage for Preview/Production origin selection, missing Preview configuration, trusted-origin allowlisting and invalid origin rejection.
- [x] Personal workspace bootstrap, owner membership and initial role checks.
- [x] Create additional team/project workspaces with normalized names, unique slugs, owner membership and audit activity.
- [x] Persist the active workspace in an HttpOnly same-site cookie; resolve it only through the authenticated user membership join and fall back safely to the personal workspace.
- [x] Add a workspace switcher and create-workspace dialog to the unified application header.
- [x] Team workspace creation with owner membership, authenticated workspace listing and server-validated active-workspace switching; secure invitations, member directory, role administration and member removal are implemented.
- [x] Enforce workspace scope in source and draft API operations.
- [x] Enforce workspace-member ownership for human attribution across monitoring, research, content, agent runtime and automation records; repair legacy cross-workspace references without deleting operational history.
- [ ] Extend tenant scoping to remaining domain operations and test cross-workspace access. Incident analytics and service-catalog health projections preserve workspace identity, with PostgreSQL coverage across two workspaces. Maintenance-window and alert-suppression creation plus maintenance-rule updates/deactivation now commit entity-linked audit events atomically; PostgreSQL coverage verifies cross-workspace mutation rejection and retained audit evidence. Research read joins and automation run-to-agent-run joins/updates carry explicit workspace identity; PostgreSQL coverage rejects cross-workspace automation-run linkage. Continue the audit across remaining domain APIs.
- [x] Add Neon/Drizzle schema and checksum-verified transactional migration runner.
- [ ] Provision Neon Preview/Production branches, configure DATABASE_URL and apply migrations.
- [x] Add typed Drizzle persistence for workspaces, sources, drafts, approvals and activity.
- [ ] Complete typed adapters for remaining research and agent-runtime tables.
- [x] Add typed Drizzle models for social account registry, publishing jobs and published posts.
- [x] Persist source registry, drafts, revision-bound approvals and activity events.
- [x] Add workspace-scoped brand profile editing with optimistic version checks.
- [x] Add PostgreSQL integration coverage for cross-workspace actor injection and member-removal retention across research, content, agent and automation records.
- [ ] Add tenant-isolation and authorization tests before onboarding real users. Runbook create/update/enable/disable operations now commit entity-linked audit events atomically and reject cross-workspace mutation; on-call rotation disablement now commits its audit event with the state change and has PostgreSQL cross-workspace coverage. Webhook signing-secret rotation now serializes against destination disablement and commits encrypted credential replacement with its actor-attributed audit event in one transaction. Notification-destination test enqueue now locks and revalidates the enabled destination in the same transaction as rate-limit enforcement, delivery creation and audit insertion; PostgreSQL coverage verifies cross-workspace rejection, disabled-destination rejection, three-per-minute enforcement and audit linkage. Destination disable/update now follows the worker's delivery-then-destination row-lock order, cancels queued/retrying deliveries before committing disablement, preserves claimed requests for fenced settlement, and records the cancellation count in the same audit transaction. Normal event enqueue now takes a shared lock on each eligible destination through insertion, so concurrent disablement either prevents enqueue or waits and cancels the inserted row. Changing a destination's event subscriptions now cancels queued/retrying deliveries for removed event types in the same audited transaction while preserving retained subscriptions; PostgreSQL coverage verifies the cancelled and claimable delivery sets. Claimed deliveries pass a transactional pre-send authorization gate that locks delivery then destination, fences stale claims, and abandons/cancels a still-claimed delivery if disablement committed before authorization; dispatch cannot decrypt credentials or send before this gate succeeds. The gate also compares the claimed encrypted-secret/key-version snapshot with the current destination under lock. If credentials rotated before authorization, it abandons that un-sent attempt, refunds its retry-budget slot and makes the delivery immediately claimable with the new credential snapshot; PostgreSQL coverage verifies no stale-secret send and successful subsequent delivery. SLO configuration changes now lock and revalidate the target HTTP monitor inside the transaction, reset only the mutable budget aggregate, and record complete before/after configuration snapshots; PostgreSQL coverage verifies cross-workspace rejection and audit provenance.

## Phase 2 — Brand and social account registry

- [x] Editable brand profile: niche, audience, positioning, voice, tone, pillars and exclusions.
- [x] Social account registry and capability/permission model.
- [x] OAuth state validation, X PKCE, callback verification and AES-256-GCM encrypted token storage for X and LinkedIn.
- [x] Token refresh where providers issue refresh tokens, local credential revocation and account disconnection.
- [x] Account connection status, provider configuration diagnostics and publish-scope capability checks.

## Phase 3 — Research operations

- [x] Research question and saved brief domain model with draft/ready/archived states.
- [x] Workspace-scoped evidence records with source provenance and explicit brief-to-evidence links; ingestion uses a provider-neutral adapter registry.
- [x] On-demand RSS/Atom feed ingestion with workspace-scoped records, source provenance and deduplication.
- [x] On-demand website article ingestion with canonical URL normalization, bounded HTML extraction, metadata, content hashes and extraction provenance.
- [x] Resolve every hostname, reject the request if any DNS answer is non-public, and pin each HTTPS socket to a checked address; manually validate every redirect and enforce response-size/time limits. Keep this adapter under security review.
- [ ] Reddit adapter after API capability and policy verification.
- [ ] daily.dev adapter after API capability verification.
- [x] RSS item deduplication, source provenance and publication timestamps.
- [x] Transparent lexical relevance ranking for brief-linked RSS evidence, with matched-term explanations and deterministic ordering.
- [x] Matching passage extraction from retained feed excerpts, with explicit excerpt-only provenance and unassessed support/contradiction state.
- [x] Model-assisted findings with supporting/contradicting/contextual/insufficient assessments through the saved workspace gateway.
- [x] Persist model selection, source excerpts, synthesis, findings and limitations for each generated research analysis.
- [x] Validate model citations against exact retained feed excerpts before persistence; unverified quotations are discarded.
- [x] Model-assisted semantic relevance ranking through the saved workspace gateway, with bounded scores, evidence-ID validation, rationales and persisted source snapshots.
- [x] Transparent evidence metadata-completeness indicators based on retained text and provenance fields; explicitly not a credibility or accuracy rating.
- [x] Evidence provenance summary with publisher-host diversity and exact duplicate detection using canonical URLs, content hashes and identical retained text; no unsupported independence claims.
- [x] Claim-level citation coverage endpoint reports distinct cited evidence, publisher-host spread, same-publisher concentration and exact repeated-URL signals; explicitly does not claim independent corroboration or source quality.
- [x] Persist RSS ingestion run history and outcomes.
- [x] Durable research ingestion through Vercel Workflow SDK with persisted workflow run IDs, queued/running/succeeded/failed/cancelled states, authenticated run history/status reads, page-reload recovery, cancellation and idempotent persistence.
- [x] Retry transient transport timeouts through Workflow retryable steps; permanent validation/content errors fail without retry.
- [ ] Verify a live Workflow run, retries, cancellation and scheduled refresh on a deployed environment after migrations 0011–0012 and deployment access are available.
- [x] Daily scheduled refresh endpoint for enabled RSS/website sources, with bearer-secret authentication, bounded batches and per-source advisory locking; Vercel Cron configuration is committed.
- [x] Provider-neutral source adapter contract and registry; unsupported providers are excluded from ingestion until their adapters are implemented and verified.
- [ ] Apply migration 0012 and configure CRON_SECRET in the deployed environment; verify the scheduled invocation.
- [x] Saved research briefs with workspace-scoped evidence selection, editable summaries and activity audit events.
- [x] Research interface lists saved briefs, links selected source entries, and edits brief summaries/status.

## Phase 4 — Agent runtime

- [x] Tenant-scoped conversation and message persistence APIs.
- [x] Provider-neutral model gateway abstraction for Vercel AI Gateway and Cloudflare AI Gateway.
- [x] Workspace-level provider/model preferences, authenticated catalog APIs and run-level immutable model snapshots.
- [x] Settings UI for gateway, provider and model selection; Cloudflare third-party IDs can be entered explicitly.
- [x] Server-side tool registry, function schemas, explicit allowlist, strict argument validation and independent workspace-role checks.
- [x] Read-only saved-evidence search plus controlled workspace-write tools for creating research briefs and content drafts.
- [x] Make brief/draft tool effects atomic with their audit event and idempotent by run/tool-call ID; replay returns the committed result rather than duplicating the entity.
- [x] Keep agent-created content in `needs_review`; agent tools cannot approve or publish.
- [x] Prompt-injection boundary for retrieved research material: tool-role untrusted-data envelope, explicit system instructions and no source text promoted to system messages.
- [x] Durable Workflow SDK orchestration with persisted workflow IDs, checkpointed run execution, status/event APIs, cancellation requests and page-reload recovery.
- [x] Tool execution audit events with tool name, outcome and evidence IDs; per-turn tool-call, round and result-size limits.
- [x] Add an immutable, run-scoped checkpoint persistence primitive with workspace scoping, input fingerprints, replay conflict detection and bounded payloads (migration 0014).
- [x] Integrate immutable model-round and tool-result checkpoints into gateway execution with canonical input fingerprints and fail-closed replay conflicts.
- [x] Add per-claim lease fencing, expired-lease reclamation, stale-worker write rejection and terminal-state fencing.
- [x] Add transactional outbox reconciliation with compare-and-set claims, bounded attempts and pending-cancellation completion.
- [x] Add PostgreSQL integration tests for concurrent run/outbox claims, stale worker writes, tool-effect replay and immutable checkpoint conflicts.
- [ ] Run the recovery suite against the connected Neon environment and complete live worker-kill/restart drills before production enablement.
- [x] Add classified, bounded exponential backoff with deterministic jitter for workflow dispatch failures; configuration failures stop immediately and automatic model inference retries remain disabled until duplicate billing and provider idempotency semantics are addressed.
- [x] Add workspace run/token budgets and per-model-round usage accounting; monetary cost remains unavailable without authoritative provider billing data.
- [x] Add privacy-safe model request latency/outcome telemetry and a workspace reliability view.
- [x] Retain completed model telemetry for 90 days with bounded daily cleanup and reconcile abandoned requests after 15 minutes.
- [x] Add persistent per-user and trusted-IP fixed-window throttles for agent message submissions, with bounded cleanup.
- [x] Add workspace-scoped distributed trace IDs and structured spans for agent runs, model requests, tools, checkpoint database operations, workflow dispatch and publishing provider calls; expose trace inspection APIs and Settings UI.
- [x] Agent UI connected to persisted conversation/message APIs and workspace model preferences.

## Phase 5 — Content and approvals

- [ ] Shared content idea and platform-specific variant model; current records remain one platform per draft.
- [x] Revision history and immutable revision binding for approvals.
- [x] Content editing with optimistic revision checks and immutable revision history.
- [x] Platform-aware authoring preflight for X and LinkedIn; explicitly label Facebook Page and daily.dev as draft-only until delivery adapters exist.
- [x] AI-assisted regeneration with model/provider provenance, user-controlled prompts and explicit save-as-new-revision behavior; generated candidates are platform-validated and remain unsaved until the user explicitly creates a new revision.
- [x] Approval/rejection lifecycle with actor, timestamp, revision binding and audit record.
- [x] Enforce approval and revision checks server-side before scheduling and immediately before publishing.
- [x] Calendar read model and timezone-aware scheduling API; scheduling requires a current revision approval and a connected account with publish capability.
- [x] Revision-request decision with required reviewer comment and immutable approval audit record.
- [x] Prevent updates to immutable content revision and approval audit rows.

## Phase 6 — Publishing and analytics

- [x] Add durable publishing jobs with scheduled availability, bounded claims, lease fencing, attempt limits and audit events.
- [x] Add OAuth-backed X and LinkedIn member account connections with encrypted tokens, capability checks and local disconnect.
- [x] Add a server-side publishing worker for X text posts and LinkedIn organic text posts; media uploads and organization-page publishing remain unsupported.
- [x] Add a deployment safety gate: live provider writes remain disabled unless OX_ENABLE_LIVE_PUBLISHING=1.
- [ ] Configure OAuth client credentials, OAUTH_ENCRYPTION_KEY and LINKEDIN_API_VERSION in deployment environments.
- [ ] Run live OAuth and text-post verification using dedicated test accounts before enabling the publishing safety gate.
- [x] Add owner/admin reconciliation for uncertain outcomes with provider post ID/URL confirmation or explicit not-published retry, both audited.
- [x] Implement provider-specific disconnect revocation: revoke X refresh and access tokens through its confidential OAuth endpoint, persist leased retry state and audit outcomes, erase token payloads after confirmation, and expose retry/status in account settings. LinkedIn is explicitly marked unsupported rather than calling an undocumented endpoint; owners are directed to remove OX from LinkedIn's authorized-app settings (CI run #53339693762 passed migrations, typecheck, tests, production build and Playwright).
- [x] Add versioned AES-256-GCM keyrings and an owner/admin rotation workflow for stored provider credentials and unconsumed OAuth states; defer leased credentials, enforce workspace isolation and atomic batches, audit each rotation, and expose batch progress in workspace settings (CI run #53338368087 passed migrations, typecheck, tests, production build and Playwright).
- [ ] External provider writes do not expose a universal idempotency key; preserve quarantine and do not blindly replay ambiguous writes.
- [x] Validate an existing published-post identity after provider-ID uniqueness conflicts before settling a publishing job; quarantine conflicting ownership instead of silently marking another draft as published (CI run #53172945270 passed all stages).
- [x] Persist a durable workspace-scoped ledger for every publishing attempt, including lease identity, provider outcome and operator reconciliation; preserve lifetime attempt numbering when an uncertain job is explicitly requeued (CI run #53180652857 passed migrations, typecheck, tests, production build and Playwright).
- [x] Align the publishing-job database state constraint with the worker's queued, publishing, uncertain and terminal lifecycle states; preserve legacy running rows (CI run #53180652857 passed all stages).
- [x] Expose bounded, workspace-scoped publishing attempt history through the existing investigation API without leaking lease tokens (CI run #53180652857 passed all stages).
- [x] Include the latest attempt outcome and lifetime attempt count in the publishing queue projection, with workspace-isolation and lease-token omission coverage (CI run #53181238234 passed migrations, typecheck, tests, production build and Playwright).
- [x] Correlate publishing attempt outcomes with actor-attributed reconciliation audit events in the bounded job trace; index the workspace/job audit lookup and verify ordering, event filtering, workspace isolation and response bounds (CI run #53182132007 passed migrations, typecheck, tests, production build and Playwright).
- [x] Require the exact current uncertain attempt ledger row to be locked before reconciliation; verify all attempt, job and draft settlements affect exactly one row and roll back on invariant violations; cover missing, wrong-number and cross-workspace attempt evidence (CI run #53336317556 passed migrations, typecheck, tests, production build and Playwright).
- [x] Make operator reconciliation idempotent with a required `Idempotency-Key`, request fingerprint, actor/payload replay validation and a workspace/job-scoped unique audit index; cover deterministic fingerprints, lookup isolation and duplicate-key rejection (CI run #53337250944 passed migrations, typecheck, tests, production build and Playwright).
- [ ] Provider-backed analytics with source and freshness metadata.
- [x] Replace dashboard preview metrics and illustrative activity bars with database-backed workspace counts and a timezone-aware seven-day activity series.
- [x] Workspace activity timeline with cursor pagination and category filters, backed by the existing activity audit stream.
- [x] Persistent per-user notification inbox, unread counts, mark-one/all-read actions and database-triggered fan-out for actionable lifecycle events.
- [x] Emit agent run success/failure/cancellation into the shared activity stream; notify the requesting user on terminal run outcomes.
- [x] Add workspace- and user-scoped in-app notification preferences with database-level inbox fan-out enforcement; audit events remain intact.
- [x] Add 180-day read-inbox retention with bounded daily cleanup; preserve unread entries and append-only activity audit records.
- [ ] Add per-channel delivery.
- [ ] Upgrade the Vercel Hobby daily cron fallback to a higher-frequency scheduler before promising exact-time delivery.

## Phase 7 — Android and production operations

- [ ] Android client consumes the same authenticated API and shared domain contracts.
- [ ] Push notifications for approvals, run completion and failures.
- [x] Add persistent rate limiting, abuse controls and workspace run/token usage budgets; authoritative monetary cost accounting remains deferred.
- [ ] Backup/restore drills, incident response and retention policy.
- [ ] Security review and production release checklist.
- [ ] Domain, legal/provider terms review and app distribution preparation.

## Phase 8 — Agentic operations, automations and monitoring

This phase expands OX from its first solution areas into a general-purpose, policy-governed operations platform. These are product capabilities to build; they must not be marked complete until the underlying trigger, persistence, execution and safety behavior exists.

- [x] Define provider-neutral automation status, trigger, autonomy, action-class, workflow-step and immutable definition-snapshot contracts; add normalized signal validation with trusted workspace binding, timestamp, recursion-depth and payload-size checks. Non-manual trigger execution remains outstanding.
- [x] Define and persist the workspace-scoped signal ledger schema with schema versions, provenance, correlation/causation IDs, recursion depth and stable deduplication constraints; transactional intake and trigger authentication remain outstanding.
- [x] Persist workspace-scoped automation definitions and immutable version snapshots transactionally; immutable version-pinned run snapshots are persisted and protected by database immutability enforcement.
- [x] Add a deterministic internal-event subscription resolver with exact event-type matching, active-state checks, tenant isolation, bounded configuration validation, recursion-depth protection and stable run idempotency keys.
- [x] Add server-only transactional internal-event intake with explicit producer/event allowlisting, payload bounds, deduplication, same-workspace resolution and version-pinned dispatch persistence.
- [x] Restrict internal-event subscription configuration to event types emitted by connected trusted producers.
- [x] Add transactional intake for authenticated manual triggers, persisting the signal, version-pinned automation run, agent run and outbox record atomically; external trigger adapters remain outstanding.
- [x] Add signed webhook trigger intake with exact-body HMAC verification, a five-minute timestamp replay window, delivery-ID deduplication, a 64 KiB streaming payload bound, encrypted/rotatable endpoint secrets, endpoint-level rate controls and transactional signal/dispatch persistence.
- [x] Add one-time and recurring schedule definitions with IANA timezone, DST and configurable missed-run policies; one-time local times resolve to stable UTC instants and reject nonexistent DST wall times.
- [ ] Complete monitor definitions with durable cursors/baselines and quiet periods. HTTP, DNS and TLS monitors persist consecutive failure/recovery streaks and expose configurable hysteresis. Worker health now classifies never-checked monitors as stale only after an activation grace period, includes their age in bounded diagnostics, and raises the existing stale-monitor alert lifecycle; monitor-specific quiet-period controls remain outstanding.
- [x] Add trusted internal domain-event triggers with explicit producer/event allowlists, causation/correlation propagation, recursion-depth limits and fail-closed loop suppression; PostgreSQL tests cover lifecycle lineage propagation and recursion-boundary suppression.
- [x] Add a typed workflow/action catalog with versioned input/output contracts, explicit role capabilities, side-effect classes, idempotency guarantees and approval policy; runtime output validation and capability checks fail closed.
- [x] Add explicit autonomy evaluation for observe, prepare, execute-approved, bounded-autonomous and restricted modes; higher-risk modes remain unavailable until their required runtime and external-effect controls are independently enabled.
- [x] Add owner/admin-only workspace background-execution pause/resume with durable audit events, advisory-lock serialization, dispatch/manual-run/step-claim enforcement, and retained queued work. This is a pause gate, not a force-cancellation mechanism for in-flight workflows.
- [x] Add a durable workspace-scoped automation dispatch queue with immutable version-pinned snapshots, idempotency, lease/claim fields, bounded attempts and dead-letter states; add bounded exponential retry policy tests.
- [x] Implement a skip-locked, lease-reclaiming dispatch worker with claim-token-fenced completion, durable agent workflow handoff, observe/prepare enforcement, workspace budgets, retry/dead-letter policy, workspace queue inspection and audited dead-letter replay/cancel controls.
- [x] Make Workflow SDK handoff atomic-idempotent with a deterministic per-workspace agent-run start Hook, retained token ownership and conflict recovery; persist the canonical Workflow run ID without overwriting a different existing identity.
- [x] Add the Automations UI dispatch queue panel with status counts, recent dispatches, refresh, and owner/admin replay/cancel actions.
- [x] Add bounded event causation/depth propagation and suppress child events at the recursion boundary. Signed generic webhooks, GitHub repository webhooks, trusted internal events, schedules and keyword/HTTP monitor signal adapters now feed the durable dispatch path; provider-native GitHub App subscription management and a higher-frequency external scheduler remain outstanding.
- [x] Add a unified research-monitor execution timeline assembled from persisted signal, ingestion, dispatch, attempt, and agent-run lifecycle records; render it in monitor activity details without duplicating event persistence.
- [x] Bound agent lifecycle history to the latest 100 events per run in monitor timelines, preventing long-running executions from creating unbounded activity responses.
- [ ] Complete the automation editor, trigger/monitor catalog and full execution timeline; manual, scheduled, signed webhook, GitHub repository webhook, trusted internal-event and keyword/HTTP monitor intake paths now create durable signals/dispatches, but the full cross-trigger editor and operator timeline remain incomplete.
- [ ] Ship reusable templates for source monitoring, competitor intelligence, service health, customer-feedback triage, content operations and recurring reports.
- [x] Add PostgreSQL integration coverage for concurrent manual-trigger idempotency, workspace/automation key isolation and atomic rollback; signed webhook/internal-event duplicate and out-of-order tests cover concurrent retries, and webhook tests cover secret revocation/rotation and tenant identity substitution. Lifecycle tests cover causation/correlation propagation and recursion-boundary suppression.
- [x] Add PostgreSQL approval-bypass integration coverage for rejected/self-approved decisions, expired approvals on lease retry, and approval expiry between worker claim and write execution; verify no write effect is committed and stale lease ownership is cleared.
- [x] Add PostgreSQL tests for cross-workspace approval principals and workspace/run identity substitution; broader tenant-isolation coverage remains outstanding.
- [ ] Extend tenant-isolation coverage to the remaining domain operations. Trigger replay and dispatch lease recovery have PostgreSQL coverage, including atomic Workflow start deduplication.
- [ ] Verify trigger delivery, monitor cadence and recovery behavior on a deployed environment before production enablement.

- [x] Settle an expired dispatch claim after a worker crash when the agent run already holds the exact operator-confirmed Workflow ID; reject conflicting IDs and select the newest verifiable handoff rather than a newer empty attempt.

## Release gates

No live publishing release until tenant isolation, encrypted credentials, revision-bound approval, idempotency and provider permission checks pass automated tests. No agent execution with external tools until authorization, prompt-injection boundaries, auditability, cancellation and usage limits are verified.


## Phase 1 — Identity, workspace and persistence (implementation update)

- [x] Select Better Auth, Neon PostgreSQL and Drizzle ORM.
- [x] Implement Better Auth GitHub OAuth route handling and sign-in UI; sign-up redirects to sign-in and password authentication is disabled.
- [x] Configure database-backed authentication rate limits; no password credential flow is enabled.
- [x] Add server-side session resolution and cookie-only Next.js proxy check.
- [x] Provision a personal workspace and owner membership on first authenticated access.
- [x] Use text Better Auth user IDs and BIGINT workspace IDs consistently in the schema and SQL migrations.
- [x] Add a checksum-verified, transactionally applied SQL migration runner.
- [x] Add workspace-scoped source and draft APIs.
- [x] Enforce same-origin mutation checks and workspace role checks.
- [x] Bind the sources and content studio UI to persistent API operations.
- [ ] Create Neon databases/branches for Preview and Production and configure DATABASE_URL.
- [ ] Apply the SQL migrations to both Neon environments.
- [ ] Verify sign-up, sign-in, sign-out, session expiry and concurrent first-workspace provisioning against Neon.
- [ ] Add tenant-isolation integration tests against PostgreSQL and test concurrent brand-profile provisioning.
- [ ] Configure transactional email and enable email verification before public onboarding.
- [x] Implement workspace switching, shareable token-bound invitations, verified-email acceptance, team membership directory, owner-controlled role changes and member removal.
- [ ] Add transactional email delivery and reminders for workspace invitations; current links are manually shared.
- [ ] Add full typed Drizzle models for all legacy research, social, publishing and agent-runtime tables.
- [ ] Generate and commit pnpm lockfile; switch CI to frozen installs.

## Phase 4 — Agent runtime (implementation update)

- [x] Add workspace-scoped conversation and message tables with typed Drizzle models.
- [x] Add authenticated conversation list/create and message history APIs.
- [x] Create queued run records, ordered initial run events and transactional outbox entries when a message is submitted.
- [x] Require an idempotency key for message submission to prevent duplicate run/message creation on retries.
- [x] Add a deterministic local demo provider that claims queued runs and persists assistant messages/results.
- [x] Complete demo run status and outbox records with an atomic queued-to-running claim.
- [x] Connect the Agent UI to persisted conversations and messages; restore the latest conversation on reload.
- [x] Replace inline demo/gateway execution with Workflow SDK orchestration and a persisted workflow run ID; keep the transactional outbox record for recovery/audit.
- [x] Add a separately scheduled outbox dispatcher, atomic outbox claiming, lease expiry recovery and per-tool checkpoints.
- [ ] Upgrade the recovery scheduler to a higher-frequency service when the deployment platform/plan supports it; current Vercel Hobby fallback runs daily.
- [ ] Configure Vercel or Cloudflare gateway credentials, select a model and verify a live authenticated request in the deployed environment.
- [ ] Add per-user BYOK credential management only after encrypted credential storage and consent controls are designed.
- [x] Evaluate Vercel Eve against the current Workflow SDK and OX durable ledgers; record the compatibility constraints and defer integration until Node 24 Preview and runtime-port proofs are available.
- [ ] Define a narrow OX agent-runtime port and compare Cloudflare Agents/Workflows against the same contract; keep PostgreSQL authoritative for all OX business state.
- [x] Add bounded run/tool event records, server-side tool registry and independent authorization policies.
- [ ] Add streaming run events and expand the read-only tool catalog only after each tool has a reviewed permission and side-effect policy.


## Schedule-trigger execution (December 2026)

- [x] Add workspace/automation-scoped schedule evaluation cursors.
- [x] Match five-field cron expressions in configured IANA timezones with DST-safe UTC slot identity.
- [x] Persist normalized schedule signals and immutable version-pinned dispatch rows transactionally.
- [x] Document latest-due-slot catch-up while the worker remains on daily Vercel Hobby cron cadence.
- [x] Support one-time absolute run instants with timezone-aware editor conversion, explicit run-once/skip policies, grace periods and stable deduplication.
- [x] Support recurring latest-due-slot or skip policies with bounded grace periods; record missed occurrences as ignored signal-ledger entries.
- [x] Fix first-tick recurring catch-up by evaluating a bounded seven-day window when no cursor exists; retain UTC slot identity and DST-safe cron matching.
- [x] Add PostgreSQL integration coverage for one-time due/not-due, duplicate suppression, missed schedules, first-tick recurring catch-up and concurrent ticks.
- [ ] Move dispatch to a higher-frequency worker before promising punctual recurring schedules.
- [ ] Add signed webhook intake, connector event subscriptions and monitor-condition polling after their credential, replay and cursor contracts are reviewed.


## Signed events, monitors and worker delivery (December 2026)

- [x] Provision workspace-scoped webhook endpoints with encrypted one-time signing secrets, rotation and revocation.
- [x] Verify HMAC-SHA256 signatures over exact raw bodies and timestamps; enforce a five-minute freshness window and payload bounds.
- [x] Persist delivery replay keys, normalized signals and immutable dispatches transactionally.
- [x] Support configured integration-event allowlists over the signed endpoint transport.
- [x] Evaluate research-source keyword monitor conditions during ingestion and deduplicate by content fingerprint.
- [x] Add an authenticated POST entry point for an external higher-frequency scheduler.
- [ ] Provision and operate an external scheduler; current checked-in Vercel cron remains daily.
- [x] Expand monitor conditions beyond research-source keyword matching with public HTTPS endpoint monitoring.
- [x] Add a GitHub-native repository webhook delivery adapter using X-Hub-Signature-256, X-GitHub-Event normalization, UUID delivery deduplication and the existing durable dispatch queue. Repository webhook setup remains manual in GitHub.
- [ ] Add provider-native app installation/subscription handshakes where supported; the GitHub adapter currently validates incoming repository webhooks but does not create/manage subscriptions through a GitHub App.

## Automation Builder and execution observability (December 2026)

- [x] Add a provider-neutral starter-template catalogue for HTTP health, TLS expiry, research keyword monitoring, weekday operations briefs and content approval review; templates remain draft-only and never carry live targets or elevated autonomy.
- [x] Add template selection to the automation creation flow, prefill supported trigger settings and require workspace-specific values to be reviewed before saving.
- [x] Extend workspace-scoped automation run history with ordered signal intake, dispatch lifecycle and agent run events, correlated by signal/run IDs and rendered as a per-run execution timeline.
- [x] Add editable automation versions with row-locked optimistic concurrency, workspace-scoped authorization and immutable version snapshots; stale edits return HTTP 409 and existing run snapshots remain pinned.
- [x] Add a typed action catalog with versioned action IDs, strict input contracts, side-effect classes, autonomy allowlists, bounded timeouts and reserved external publishing.
- [x] Add a workflow-definition editor and server-side validator; persist workflow snapshots and action allowlists with immutable automation versions.
- [x] Revalidate queued and manually initiated runs against the exact workspace-scoped immutable version row before creating an agent run; reject snapshot drift, identity/version mismatch, malformed workflows and allowlist mismatch.
- [x] Build prompts, autonomy policy and run metadata from pinned immutable versions rather than mutable current automation fields; persist canonical SHA-256 definition digests for trace correlation.
- [x] Materialize each configured workflow step into a workspace-scoped execution ledger row with immutable action identity, exact saved input snapshot, canonical input hash, version digest, lifecycle state, attempt counter and lease fields.
- [x] Persist workflow-step lifecycle states in the run timeline and expose step status, action class, input hash and failure code in workspace-scoped run history.
- [x] Add a server-side adapter registry with one reviewed read-only saved-evidence adapter; workspace-write and external-write adapters remain disabled, and model-generated arguments cannot replace configured inputs or authorize actions.
- [x] Add deterministic step-claim validation against the immutable run snapshot, action version/class, autonomy, exact input hash and workspace/run identity.
- [x] Add fenced step leases, bounded attempts, expired-lease reclamation, lease renewal and stale-worker rejection.
- [x] Add immutable per-step checkpoints with one checkpoint per workspace/run/step, exact input-hash binding and atomic checkpoint/result-state persistence.
- [x] Add append-only approval decisions bound to workspace, automation run, automation version, definition digest, step, action version and exact input hash.
- [x] Add an authenticated approval endpoint. Only workspace owners/admins may decide; the requester cannot approve their own run; expired, mismatched, duplicate or ineligible approvals fail closed.
- [x] Add PostgreSQL integration coverage for step tenant isolation, cross-workspace foreign-key rejection, checkpoint replay/conflict, checkpoint immutability, concurrent expired-lease recovery, approval binding rejection and role/separation-of-duties enforcement.
- [x] Implement the first deterministic read-only adapter for workspace saved-evidence search. It uses exact saved inputs, rechecks current workspace membership, scopes every query by workspace, escapes LIKE wildcards, bounds result count/output and honors cancellation checks. No network or external side effects are available.
- [x] Add PostgreSQL integration coverage for the read-only saved-evidence adapter: tenant isolation including mismatched source/workspace references, literal SQL LIKE wildcard handling, membership revocation, cancellation while blocked on membership locking, result-count limits and bounded output fields.
- [x] Add PostgreSQL integration coverage proving a parent run cancellation prevents a pending step from being claimed and clears its lease fields.
- [x] Implement and security-test the approval-gated research-brief workspace-write adapter with exact-input execution, authorization, cancellation ordering, bounded output and durable idempotency. Content drafts remain needs-review; approval does not schedule or publish them.
- [x] Add a bounded step worker that polls the durable immutable step ledger, schedules oldest work fairly across workspaces, and uses fenced claims plus lease recovery; wire it into the authenticated automation worker entry point.
- [x] Enforce workflow step order at claim time: a step waits for its predecessor, and is blocked when a predecessor reaches a failed/blocked/cancelled terminal state.
- [x] Propagate parent agent-run cancellation to pending automation steps before claim and poll cancellation during active adapter execution, aborting the adapter signal and preventing a cancelled run from being checkpointed as successful.
- [x] Serialize step completion against the same transaction-scoped advisory lock used by parent-run cancellation; retain the parent row lock for timeline sequence allocation and recheck cancellation before checkpoint insertion, with PostgreSQL race coverage for both lock orders.
- [x] Add a partial queue index for pending and running steps so durable polling can use status/lease/age order without scanning terminal history.
- [x] Serialize step-completion timeline sequence allocation by locking the parent agent-run row, preventing concurrent step completions from allocating the same event sequence.
- [ ] Add a dedicated transactional step outbox if delivery volume requires event-driven wakeups, plus retry classification and recovery drills. Current polling cadence inherits the daily Vercel Hobby cron unless an external scheduler is configured.
- [x] Add PostgreSQL integration coverage for cancellation-versus-completion, stale step-worker completion after lease takeover, live/expired lease renewal, duplicate completion replay and oversized output rejection.
- [x] Require explicit approval for internal research-brief workspace writes, bind approval to the immutable automation/step/input identity, enforce requester/approver separation and revalidate approval before a new effect is committed.
- [x] Block runtime-disabled actions before creating approval requests, so operators are not asked to approve steps that cannot execute.
- [x] Add PostgreSQL integration coverage for concurrent conflicting approval decisions and concurrent duplicate step completion/replay, synchronized to prove both transactions are concurrently waiting at their database lock boundaries.
- [x] Add PostgreSQL integration coverage proving dispatch claims take one eligible item per workspace before a tenant receives a second slot in the same batch.
- [x] Normalize raw PostgreSQL bigint dispatch identifiers at the claim boundary and reject unsafe/non-positive identifiers before worker processing.
- [x] Recheck queued dispatch availability during the claim update so a concurrent retry cannot bypass its backoff deadline.
- [x] Add PostgreSQL integration coverage for signal/dispatch uniqueness constraints and timestamp storage when event rows are inserted out of order; this verifies database-level behavior, not the complete intake/worker delivery path.
- [x] Add PostgreSQL integration tests through the signed webhook intake service and trusted internal-event transaction path: concurrent duplicate deliveries produce one signal/dispatch, delivery keys remain idempotent, producer occurred_at is preserved independently of received_at, GitHub provider/signature/subscription gates are enforced, and cross-workspace internal subscriptions are excluded.
- [x] Propagate the signal correlation ID and causation chain into automation dispatch, agent-run snapshots, run events, outbox payloads, step timeline events, activity metadata and lifecycle events; retain original occurred/received timestamps and measured delivery lag.
- [x] Persist immutable correlation/causation IDs on workflow steps, approval decisions and checkpoints; include them in step claims, adapter context, checkpoint replay/completion, approval results and workspace run-history reads.
- [x] Bind approval/checkpoint inserts to the parent step trace in PostgreSQL and prevent updates to a step's correlation/causation identity.
- [x] Propagate trace identity into step records and initial run/step events for both background dispatches and manual run-now requests.
- [x] Extract step candidate polling and add PostgreSQL coverage proving first-slot-per-workspace ordering and FIFO ordering within each workspace.
- [x] Validate signed producer occurredAt values as RFC3339 calendar/time/offset values; reject impossible dates and clock/offset fields rather than silently normalizing them.
- [x] Add PostgreSQL pause/claim race coverage: dispatch and workflow-step claimers wait behind a pause-owned workspace advisory lock, and a pause waits for a claim critical section that acquired the lock first.
- [x] Add a workspace-scoped dispatch queue read model that marks queued and still-claimed rows as held while background execution is paused, with a held-count overlay that clears on resume without mutating dispatch history.
- [ ] Verify these migration and execution paths against a migrated Neon environment before production enablement.
- [ ] Verify templates, run timelines, approval handling and worker recovery against a migrated Neon environment before production enablement.

- [x] Add PostgreSQL integration coverage proving dispatch recovery finalizes previously enqueued workflows without starting duplicates and terminal agent runs are not restarted; support optional workspace-scoped dispatch processing for isolated recovery.

## Worker health and queue diagnostics (December 2026)

- [x] Persist authenticated worker invocations with durable running/succeeded/partial-failure/failed states and bounded stage summaries; stale running rows expose interrupted invocations.
- [x] Add an owner/admin-only workspace diagnostics API with expected-cadence overdue detection, dispatch queue age, due backlog, stale dispatch claims, pending workflow steps, expired step leases and dead-letter counts; add partial workspace/status/lease indexes for diagnostic access paths.
- [x] Add a worker health and queue-lag panel to the Automations workspace UI.
- [x] Bound and document expected invocation cadence configuration; the default remains the daily Hobby cron and does not imply an external scheduler is provisioned.
- [ ] Add alert delivery for overdue invocations and sustained queue-age thresholds after notification routing and deduplication policies are defined.
- [ ] Add retention/archival policy for invocation history before enabling high-frequency scheduling at scale.
- [ ] Verify worker health and queue diagnostics against migrated Neon Preview and Production databases before release.


## Scheduler liveness and recovery verification (December 2026)

- [x] Add an independently callable, bearer-authenticated scheduler health probe that reports the latest durable worker invocation, expected cadence, grace window and explicit healthy/running/degraded/stale/overdue/unobserved states without mutating queue state.
- [x] Add bounded scheduler cadence/grace configuration parsing and deterministic state-transition tests for missing, healthy, failed, active, stale and overdue invocations.
- [x] Return a bounded `Retry-After` hint on partially failed worker ticks, with validated configuration and deterministic policy tests; successful ticks omit the header.
- [ ] Verify an external scheduler honors the retry hint with a capped attempt budget and safe full-tick replay behavior.
- [ ] Configure an independent uptime monitor to call the health probe; do not rely on the worker scheduler to monitor its own absence.
- [ ] Verify concurrent invocation, process interruption, stale completion fencing, queue lease recovery and scheduler outage/recovery against an isolated Neon Preview database.
- [ ] Validate higher-frequency scheduling against database connection limits, worker duration, query load and retry/concurrency controls before enabling it.


## Worker health credential isolation (December 2026)

- [x] Add a dedicated read-only health-probe credential; when configured, reject worker-execution and legacy cron credentials on the health endpoint.
- [x] Share worker bearer authentication across GET/POST execution routes and the health probe; compare UTF-8 byte lengths safely before constant-time comparison.
- [x] Add unit coverage for credential purpose separation, legacy fallback, malformed headers and non-ASCII secret byte lengths.
- [ ] Configure and verify `AUTOMATION_WORKER_HEALTH_SECRET` in the target environment before connecting an external uptime monitor.


## Worker alert-sweep operational readiness (December 2026)

- [x] Persist alert-sweep attempt state, last successful completion, page/transition counters, consecutive failures, bounded error codes and expired-lease history.
- [x] Renew the five-minute sweep reservation before each workspace; fence renewals and cursor/page completion by the current lease token.
- [x] Record expired lease takeovers and retry the persisted page without allowing an older lease holder to advance the cursor.
- [x] Expose bounded platform-wide sweep health/counters in the owner/admin Worker health diagnostics and Automations UI.
- [x] Add deterministic health-state tests and PostgreSQL integration coverage for concurrent reservations, active-lease skipping, successful page telemetry and expired-lease recovery.
- [ ] Run the sweep concurrency/lease-expiration drill against an isolated Neon Preview deployment after migrations are applied.
- [ ] Verify alert freshness under the actual external scheduler cadence before treating workspace alerts as real-time.



## Alert-sweep failure recovery verification (December 2026)

- [x] Add PostgreSQL integration coverage proving a failed workspace leaves the cursor before the failed workspace and the next sweep retries it successfully.
- [x] Add PostgreSQL integration coverage proving an old lease token cannot renew or release a page after a newer token takes ownership.
- [ ] Run isolated Neon Preview fault-injection and lease-takeover drills before production enablement.



## Independent worker health probe (December 2026)

- [x] Extend the independent read-only health probe to inspect scheduler invocation and alert-sweep freshness in one repeatable-read snapshot.
- [x] Return bounded alert-sweep status, last-success age, page counters and lease-expiration diagnostics without exposing lease tokens or cursors.
- [x] Return HTTP 503 when scheduler liveness or alert-sweep freshness requires attention; tolerate an unobserved sweep only while the first worker invocation is actively running.
- [x] Add deterministic combined-health policy tests for healthy, running, failed, stale and degraded states.
- [ ] Connect and verify an independent uptime monitor with the dedicated health-only credential.


- [x] Add PostgreSQL integration coverage for expired dispatch lease takeover, stale claim-token fencing, first-slot-per-workspace fairness, paused-workspace exclusion and retry backoff eligibility.

## Automation execution timeline (December 2026)

- [x] Merge workflow-step lifecycle, approval-decision and immutable-checkpoint metadata into the workspace-scoped automation run read model.
- [x] Add chronological timeline entries for planned/started/terminal workflow steps, approval decisions and checkpoint outcomes alongside signal, dispatch and agent events.
- [x] Expose step status, attempt count, action version/class, shortened input hash and approval/checkpoint state without returning raw step inputs, outputs, claim tokens or lease tokens.
- [x] Add deterministic timeline composition tests for ordering, metadata bounds and malformed timestamps.
- [x] Stream new run events to an open run-history view with tenant-scoped resumable cursors, bounded connection lifetime and automatic client reconnection.
- [x] Refresh the existing read model on streamed event notifications; keep raw event payloads out of the streaming channel.
- [x] Add a workspace/cursor index for incremental event polling and unit tests for cursor parsing and SSE framing.
- [ ] Verify run-history rendering and stream reconnect behavior against migrated Neon Preview data before production enablement.

## Service catalog tenant isolation (December 2026)

- [x] Add PostgreSQL integration coverage proving cross-workspace monitor links and service dependencies are rejected by composite tenant foreign keys.
- [x] Verify a user from another workspace cannot be assigned as a service owner, and that removing an owner’s workspace membership clears the service ownership reference.
- [x] Verify a service update scoped to one workspace cannot mutate a service belonging to another workspace.
- [ ] Extend equivalent cross-workspace identity-substitution coverage across incident operations and remaining workspace domains; this focused service-catalog suite does not complete the broader tenant-isolation requirement.

## Incident operations tenant isolation (December 2026)

- [x] Add PostgreSQL integration coverage rejecting incidents that combine a workspace with another workspace's automation.
- [x] Verify incident timeline events cannot be inserted under a different workspace from the incident owner.
- [x] Verify incident runbooks cannot be substituted across workspace boundaries.
- [x] Verify maintenance windows cannot reference another workspace's automation.
- [x] Verify on-call rotations cannot include users who are not members of the rotation workspace.
- [x] Add PostgreSQL integration coverage rejecting cross-workspace notification destinations, incident references on deliveries, and alert-suppression automation references.
- [ ] Continue tenant-boundary coverage for remaining workspace-owned records and historical actor attribution; this focused suite does not complete the broader tenant-isolation requirement.

## Escalation recipient tenant ownership (December 2026)

- [x] Enforce workspace membership for explicitly configured member escalation steps with a composite foreign key; removing membership removes the stale step.
- [x] Reject escalation-run direct recipients that do not belong to the incident workspace.
- [x] Clear the normalized direct recipient on membership removal while preserving the historical recipient ID snapshot.
- [x] Add PostgreSQL integration coverage for cross-workspace recipient substitution and membership-removal behavior.


## Escalation rotation tenant ownership (December 2026)

- [x] Enforce workspace ownership for configured escalation-step rotation references.
- [x] Enforce workspace ownership for persisted escalation-run rotation references.
- [x] Clear the normalized rotation reference when a rotation is deleted while preserving the resolved recipient ID snapshot.
- [x] Add PostgreSQL integration coverage for cross-workspace rotation substitution and deletion behavior.


## Workspace membership management (December 2026)

- [x] Add workspace-scoped invitation records with SHA-256 token digests, seven-day expiry, role constraints, pending-invitation uniqueness and composite inviter/accepter membership foreign keys.
- [x] Limit each team workspace to 25 unexpired pending invitations and serialize invitation creation to enforce the quota under concurrency.
- [x] Add owner/admin invitation creation and revocation APIs; raw invitation tokens are returned once and never stored.
- [x] Require an authenticated GitHub account with a verified, exact-matching email address to accept an invitation.
- [x] Commit invitation acceptance, membership insertion and activity audit event atomically; switch the active workspace after acceptance.
- [x] Add workspace member listing, owner-controlled role changes, protected owner membership and authorized member removal.
- [x] Add workspace Settings UI for member directory, invitations, role management, revocation and link copying.
- [x] Preserve invitation callback paths through GitHub OAuth sign-in.
- [x] Add unit and PostgreSQL integration coverage for token policy, role policy, invitation uniqueness, lifecycle constraints and invalid input.
- [ ] Apply migration 0064 to Neon Preview/Production and verify invitation creation/acceptance across two authenticated GitHub accounts.
- [ ] Add transactional email delivery and invitation reminders.


## Incident actor attribution tenant isolation (December 2026)

- [x] Enforce same-workspace membership for incident acknowledger, assignee and resolver identities with composite foreign keys.
- [x] Clear live actor references when workspace membership is removed while preserving incident lifecycle timestamps and state.
- [x] Enforce same-workspace membership for the actor who last updated workspace monitoring policy.
- [x] Clean up legacy cross-workspace actor references before adding constraints.
- [x] Add PostgreSQL integration coverage for cross-workspace actor substitution and membership-removal behavior.
- [ ] Apply migration 0065 to Neon Preview/Production and verify incident assignment and policy updates against migrated databases.


## Monitoring actor attribution and audit integrity (December 2026)

- [x] Enforce same-workspace membership for runbook creators/editors, maintenance window/schedule creators, alert-suppression creators, notification-destination creators, on-call-rotation creators, incident timeline actors and escalation-run recipient attribution.
- [x] Repair legacy cross-workspace attribution before applying composite foreign keys.
- [x] Preserve operational records and resolved escalation recipient snapshots when members leave; clear only live member references.
- [x] Add PostgreSQL integration coverage for foreign actor injection and member-removal history preservation.
- [ ] Apply migration 0066 to Neon Preview/Production and verify operational workflows.

## Workspace actor and resource ownership (December 2026)

- [x] Enforce workspace membership for research, content, agent-runtime and automation human attribution with composite foreign keys.
- [x] Preserve immutable automation execution/version snapshots when a member leaves; do not rewrite historical requester/creator identity.
- [x] Add notification recipient and preference membership constraints, and require inbox notifications to reference activity events from the same workspace.
- [x] Enforce same-workspace links for research runs and briefs, content drafts/revisions/approvals, publishing jobs/posts, agent runs/conversations, automation versions and integration credentials.
- [x] Detach invalid optional draft/account/research/credential associations without deleting the underlying content or credentials.
- [x] Extend tenant integrity to research items, agent messages/checkpoints, automation signal definitions and automation-run signal references.
- [x] Validate required historical relationships before adding constraints; fail migrations with targeted diagnostics rather than silently deleting or rewriting history.
- [x] Add PostgreSQL integration tests for cross-workspace research, content, agent, automation and notification relationship injection.
- [x] Repair the legacy duplicate research-run status check so the durable scheduler can persist the documented `queued` lifecycle state.
- [ ] Confirm the complete migration 0066–0071 and integration-test suite is green on the latest `dev` commit.
- [ ] Apply migrations 0066–0070 to Neon Preview and verify cross-workspace rejection, member-removal behavior and migration duration against representative data before requesting production release approval.
- [x] Preserve immutable content-revision bodies while allowing only the author reference to be detached during membership removal; cover the offboarding path with PostgreSQL integration tests.
- [x] Add deferred notification foreign-key validation migrations so large inbox tables are not fully scanned while the constraint-creation migration holds its transaction locks.
- [x] Keep notification preferences independent of membership lifetime so member removal/rejoining does not silently reset delivery opt-outs; preference writes remain authorized by application membership checks.
- [ ] Validate notification constraints in migrations 0072–0074 and measure lock/validation duration on a representative Neon Preview dataset.
- [ ] Audit remaining workspace-owned tables for composite parent-child relationships not yet covered by database constraints.


## GitHub OAuth identity verification and sign-in recovery (December 2026)

- [x] Resolve GitHub primary verified email through the authenticated /user/emails endpoint instead of trusting a possibly-null or unverified /user profile email.
- [x] Keep Better Auth provider-side email verification and same-email-only linking; do not mark GitHub as an unconditional trusted provider or allow different-email linking. Permit legacy local-row recovery only while GitHub is the sole sign-in method and verified primary email is required.
- [x] Fail closed when GitHub does not grant email access or does not return a primary verified address.
- [x] Remove the duplicate generic OAuth error query parameter so Better Auth specific callback error is preserved and rendered.
- [x] Explain GitHub App Email Addresses: Read-only permission and exact callback URL requirements in the authentication runbook.
- [x] Fix PostgreSQL integration-test fixture leakage after the notification-preference member rejoin test so following tenant-boundary assertions run with the intended nonmember state.
- [ ] Verify sign-in end-to-end against the production GitHub App and Neon database after the code is merged and deployed; no production database or deployment changes were made as part of this implementation.

 
## OAuth release-blocking CI correction (December 2026)

- [x] Omit GitHub avatar image when GitHub returns null; Better Auth OAuth2UserInfo accepts an optional string image, not a nullable image.
- [x] Add regression coverage for accounts without a GitHub avatar.
- [ ] Require typecheck, unit/integration tests and production build to pass on the exact merged source revision before further release promotion.

 
## Notification preference membership race and branch CI (December 2026)

- [x] Serialize preference updates with workspace membership removal using a PostgreSQL key-share row lock held through the preference upsert.
- [x] Return 403 if membership has already been removed before the preference write obtains its authorization lock.
- [x] Add a PostgreSQL concurrency integration test that observes the member-removal transaction blocked on the row lock, commits the authorized preference update, and verifies the preference survives after removal.
- [x] Run CI on pushes to the persistent dev branch as well as main and feature branches, so direct implementation commits are continuously verified when no pull request is open.

 
## Immutable activity actor display snapshots (December 2026)

- [x] Snapshot the actor's display name on activity-event insertion, so later profile changes do not rewrite historical attribution.
- [x] Capture activity actor display names before workspace membership removal clears the live actor foreign key.
- [x] Render activity history from the immutable snapshot with a live-user fallback for older rows.
- [x] Backfill snapshots for historical events whose actor reference still exists; actor IDs already nulled by older migrations cannot be reconstructed.
- [x] Add PostgreSQL integration coverage for actor snapshot insertion and membership-removal retention.


## Immutable requester attribution for durable runs (December 2026)

- [x] Capture requester user ID and display-name snapshots when agent and automation runs are inserted.
- [x] Backfill requester snapshots for existing runs whose live requester reference remains available.
- [x] Preserve requester snapshots before workspace membership removal clears the live requester foreign key.
- [x] Keep automation execution snapshots immutable except for the narrow requester-attribution maintenance transitions required for snapshot capture and FK detachment.
- [x] Expose immutable requester attribution in active agent-run and automation-run read APIs; snapshots never grant current workspace access or execution authority.
- [x] Add PostgreSQL integration coverage for insert-time capture and requester identity retention after offboarding.

## Incident notification delivery reliability (December 2026)

- [x] Fence delivery settlement and destination health updates with the current claim token in one database statement; stale workers cannot overwrite a newer attempt's destination status.
- [x] Clear claim timestamps and tokens on terminal/retry settlement so queue state is explicit and stale leases are easier to inspect.
- [x] Classify permanent destination/security failures separately from retryable network and HTTP failures; retry 408, 425, 429 and 5xx responses.
- [x] Make delivery replay eligibility, state transition and audit event one transaction; lock the destination during replay so disable/replay races serialize.
- [ ] Add delivery-worker concurrency integration coverage and verify recovery after lease expiry against a deployed scheduler.


## Remaining workspace resource relationship integrity (December 2026)

- [x] Enforce composite workspace/run foreign keys for agent usage, model attempts, run events and transactional outbox records.
- [x] Enforce same-workspace brief, research-item and contributor membership links for research brief items.
- [x] Enforce same-workspace run, publishing-job and parent-span links for distributed trace spans; detach invalid optional correlations without deleting trace history.
- [x] Enforce same-workspace webhook endpoint and signal links for inbound webhook delivery records; detach invalid optional signal references.
- [x] Add PostgreSQL integration coverage for cross-workspace relationship injection and valid same-workspace writes across these resource families, including trace parent spans.
- [ ] Apply migration 0078 to Neon Preview and verify migration duration and relationship constraints against representative data before production release approval.

- [x] Make notification-destination disablement atomic with pending-delivery cancellation and its audit event; preserve in-flight claims for fenced settlement and verify worker-claim serialization in PostgreSQL integration coverage.
- [x] Honor HTTP Retry-After delta-seconds/date guidance for transient incident notification failures, with a bounded six-hour delay and exponential-backoff floor.


## Notification worker lease recovery hardening (December 2026)

- [x] Lock both delivery and destination rows explicitly during worker claims, using SKIP LOCKED so concurrent workers cannot claim from a destination being disabled.
- [x] Record the previous delivery state in the claim result and expose reclaimed-lease and disabled-destination cancellation counts from the worker batch result.
- [x] Clear both claim token and claim timestamp when a worker cancels a delivery for a disabled destination.
- [x] Add PostgreSQL integration coverage proving concurrent workers claim distinct deliveries, an expired claim is reclaimed with a rotated fencing token, the attempt budget advances, the abandoned worker cannot settle, and the current worker can complete the delivery.
- [ ] Run concurrent multi-worker and worker-kill/restart recovery drills against the connected Neon environment and verify scheduler cadence before production enablement.


## Notification delivery idempotency propagation (December 2026)

- [x] Propagate the persisted delivery idempotency key to generic webhook and custom HTTP destinations using the documented OX-specific header.
- [x] Pass a stable SHA-256-derived, destination-scoped key to the Resend email API so multiple destinations sharing one provider account cannot collide, while retries for one destination remain deduplicable.
- [x] Keep provider behavior explicit: do not imply Slack, Discord or Twilio provide idempotency guarantees where the adapter does not have a documented provider contract.
- [x] Hash persisted idempotency keys together with destination identity before emitting outbound headers, preventing header injection and collisions across destinations sharing a provider account.
- [x] Verify unit policy behavior and PostgreSQL lease-recovery coverage that the persisted key does not rotate when a delivery claim is reclaimed.
- [ ] Validate duplicate suppression against a controlled webhook receiver and Resend test account; provider-side deduplication is best-effort and does not turn OX's at-least-once delivery into exactly-once delivery.

- [x] Make PATCH-based notification destination disablement atomically cancel queued/retrying deliveries, clear claim metadata, and audit the cancellation count; re-enablement does not revive cancelled work.
- [x] Expose workspace-scoped notification delivery health metrics (queue states, due backlog, expired claims, retry schedule) and actionable diagnostics in the destination API.

- [x] Clear both claim token and claim timestamp when an operator cancels a queued/retrying notification delivery; keep already-claimed in-flight requests untouched and cover the lease invariant in PostgreSQL integration tests.
- [x] Add an owner/admin retry-now action for retrying deliveries; serialize against worker claims, require an enabled destination, preserve the attempt budget and stable idempotency key, and audit the operator request.
- [x] Bound notification worker lease recovery: expired claims at the attempt limit become dead-lettered, recoverable claims rotate their fencing token and consume one attempt, and expired claims for disabled destinations are cancelled without consuming attempts.
- [x] Keep worker invocation metrics accurate when a batch includes recovery-only cancellations or dead-letter transitions; count only rows actually claimed for delivery as claimed.
- [x] Surface queue health, due backlog, retry schedule, active claims, expired-claim warnings and dead-letter counts in the incident operations UI; expose replay, retry-now and cancellation controls with state-aware eligibility and refresh feedback.
- [x] Refresh notification delivery health automatically every 60 seconds while the operations view is visible, without polling in background tabs.
- [x] Keep raw provider response excerpts out of the operator-facing destination API; retain bounded error codes and HTTP status diagnostics instead.
- [x] Extract the production notification claim/recovery transaction into a shared unit so PostgreSQL integration coverage exercises the exact worker SQL rather than a copied approximation; support an explicit workspace scope for isolated tests.
- [x] Add notification lifecycle metrics to the repeatable-read worker health snapshot: queue states, due retries, stale claims, lease-exhaustion dead letters, queue/claim ages and last success/dead-letter timestamps.
- [x] Surface notification queue health separately in the Automations Worker health panel and document the read-only, workspace-scoped diagnostics contract.
- [x] Add PostgreSQL integration coverage for the production claim/recovery transaction and notification health aggregation, including cross-workspace isolation.
- [x] Extend the durable worker alert sweep with delayed notification delivery/retry, expired notification claim, notification dead-letter and worker-lease-exhaustion signals; deduplicate and route opened/recovered transitions through the existing notification outbox.
- [x] Add bounded notification alert thresholds and unit/PostgreSQL integration coverage for alert severity, activation, recovery and event routing.
- [x] Add unit coverage for operator action visibility across delivery states and destination enablement.


## Notification outbound transport verification (December 2026)

- [x] Extract the production HTTPS send path behind injectable DNS and request-transport boundaries while keeping public-address validation, DNS pinning, TLS verification, bounded response reads and request timeouts in the production implementation.
- [x] Exercise the production request-preparation path with a controlled idempotent receiver: simulate receiver-side acceptance followed by a lost response, retry the same delivery, and verify one receiver side effect with a stable provider key and body.
- [x] Verify mixed public/private DNS answers fail closed and never reach the transport.
- [x] Verify separate notification destinations sharing one Resend account receive distinct provider idempotency keys.
- [ ] Run a live controlled webhook receiver and Resend test-account verification; deterministic transport tests do not prove third-party provider retention windows or live account behavior.


## Concurrent incident notification dispatch (December 2026)

- [x] Dispatch each already-claimed notification independently in parallel, bounded by the existing eight-row claim ceiling, instead of serializing provider network latency across the batch.
- [x] Preserve per-delivery fencing tokens, stable idempotency payloads, retry classification, retry-after scheduling and settlement error propagation during concurrent dispatch.
- [x] Report stale settlement races separately and count only deliveries whose current claim successfully settled.
- [x] Add worker-dispatch tests for concurrent progress, reclaimed delivery identity, retryable timeout, permanent/exhausted failures, stale settlement, recovery-only rows and database settlement failure.
- [x] Add PostgreSQL-backed end-to-end worker dispatch coverage using the real claim, outbound transport and settlement path, including ambiguous timeout/retry idempotency and expired-lease fencing recovery; CI caught and corrected UUID destination fixture typing.
- [x] Order due notification claims by a correlated count of older eligible deliveries per workspace so each eligible workspace receives a first claim slot before a busy workspace receives a second; preserve FIFO order within each workspace without window functions in the lockable query.
- [x] Add PostgreSQL integration coverage for bounded claim-batch fairness across workspaces and verify that the returned claim batch preserves the fairness order.
- [x] Add PostgreSQL integration coverage for simultaneous workers claiming disjoint deliveries through the production `SKIP LOCKED` path, including parallel claims against a shared destination.
- [x] Verify disabled-destination recovery cancels queued/retrying work without consuming attempts while leaving active non-expired claims untouched; verify a locked oldest row is skipped without blocking the next eligible delivery.
- [x] Emit privacy-safe per-batch worker telemetry with elapsed time and aggregate settlement counters; failure logs omit delivery data and preserve the original error for scheduler retry.
- [x] Use shared skip-locked destination-row locks so parallel workers do not serialize on a destination while destination-disable operations still exclude new claims.
- [x] Add partial PostgreSQL indexes for workspace-fair due-delivery scans and expired-claim recovery; keep Drizzle schema definitions aligned with migration 0079.
- [x] Persist one durable attempt record for every actual delivery claim, including lifetime attempt sequence, retry-budget position, claim token, start/completion time, duration, HTTP status and bounded error code.
- [x] Mark a prior started attempt abandoned when its claim lease expires and atomically create the replacement attempt with the new fencing token; preserve the ambiguity of remote acceptance after worker interruption.
- [x] Settle delivery state, matching attempt history and destination health in one fenced database statement; refuse outbound sends when the durable attempt record is missing.
- [x] Preserve lifetime attempt numbering across operator replay while resetting only the delivery retry budget.
- [x] Enforce workspace ownership of attempt history with a composite delivery foreign key and verify cross-workspace attempt injection is rejected in PostgreSQL integration coverage.
- [x] Expose recent per-delivery attempt history and bounded diagnostics in the owner/admin API and incident operations UI without returning credentials, payloads or provider response bodies.
- [x] Add an indexed workspace-scoped abandoned-attempt health read model with rolling one-hour and 24-hour counts and latest-abandoned timestamp.
- [x] Alert on recent abandoned notification attempts with a bounded configurable threshold, warning/critical escalation, automatic recovery and transactional outbox events.
- [x] Surface abandoned-attempt counts in the destination health API and incident delivery pipeline UI; document the ambiguity of remote acceptance after worker interruption.


- [x] Add a process-level PostgreSQL integration drill that kills a real notification worker after claim, verifies durable attempt retention, and recovers through the production claim/settlement path with stale-token fencing.
- [ ] Run the complete notification worker integration suite and process-kill/restart drill against an isolated Neon Preview environment.


## Notification attempt-history integrity (December 2026)

- [x] Reconcile active notification delivery claims against durable started-attempt rows using the same workspace, delivery ID and fencing token.
- [x] Detect both claimed deliveries missing a matching started attempt and started attempts that no longer own an active claim.
- [x] Add workspace-scoped partial indexes for started-attempt and active-claim integrity lookups and align the Drizzle schema.
- [x] Raise a critical workspace alert for attempt-history mismatches, route open/recovery transitions through the transactional notification outbox, and cover policy plus PostgreSQL recovery behavior.
- [x] Keep unrelated expired-claim alert fixtures internally consistent by persisting and settling their matching attempt rows.
- [ ] Investigate and repair any historical inconsistencies found in a connected Neon Preview environment before production enablement.


## Worker execution performance diagnostics (December 2026)

- [x] Add a repeatable-read rolling 24-hour execution summary to owner/admin worker diagnostics: invocation volume, success/partial-failure/failure/running counts, terminal success rate, and p50/p95 completed duration.
- [x] Add PostgreSQL integration coverage using persisted invocation fixtures to verify outcome aggregation, percentile ordering and bounded success-rate values.
- [x] Document the distinction between invocation performance metrics and scheduler freshness/SLO guarantees.
- [ ] Establish measured queue-throughput and duration baselines against isolated Neon Preview before defining production SLOs.
- [x] Add 24-hour per-stage run counts, failure counts, average duration and p95 duration to the owner/admin worker-health snapshot.
- [x] Add PostgreSQL integration coverage for stage aggregation using durable invocation fixtures.
- [x] Document stage-level diagnostics and their limits.

- [x] Expose 24-hour invocation outcomes, success rate, p50/p95 duration, stage-level failure rates/durations and retention backlog in the owner/admin Automations health panel.

## Worker invocation history retention (December 2026)

- [x] Add a configurable 90-day default retention policy for completed worker invocation summaries, bounded to 30–365 days.
- [x] Run retention as a worker pipeline stage with a maximum 500-row delete batch; never prune active `running` invocations.
- [x] Add a partial index for oldest-first completed invocation cleanup and align the Drizzle schema.
- [x] Extend PostgreSQL integration coverage to hold expired rows under a competing transaction, prove cleanup skips locked rows without blocking, drain remaining rows in later bounded passes, and preserve recent and active invocations.
- [ ] Verify retention cleanup and query plans against an isolated Neon Preview dataset with representative invocation history before enabling higher-frequency scheduling at scale.


## Worker retention operational visibility (December 2026)

- [x] Add retention backlog diagnostics to the repeatable-read owner/admin worker-health snapshot using the same effective retention policy as cleanup.
- [x] Report expired completed invocation count, oldest eligible timestamp, configured retention/batch bounds, and old-running rows excluded from deletion.
- [x] Add PostgreSQL integration coverage that observes 503 expired summaries, verifies the count falls after a 500-row pass, verifies the backlog drains on the next pass, and confirms old running invocations remain visible.
- [x] Document the health response fields and clarify that backlog counts are observational, not cleanup reservations.
- [ ] Verify the diagnostic query plan and retention backlog against a representative Neon Preview dataset.


## Queue pressure and notification attempt diagnostics (December 2026)

- [x] Surface dispatch queue age, due/queued/claimed counts, stale claims and dead-letter state in the owner/admin worker panel.
- [x] Surface workflow-step lifecycle distribution, oldest pending age, expired leases, blocked work and approval waits.
- [x] Expose notification abandoned-attempt windows and oldest abandoned age in the operator interface.
- [x] Surface both notification claim-integrity checks without exposing claim tokens or mutating delivery state.
- [x] Document the distinction between point-in-time queue age, scheduler cadence, abandoned attempts and integrity anomalies; do not imply historical throughput without persisted time-series data.
- [ ] Verify the expanded operator panel against migrated Neon Preview fixtures containing stale claims, blocked/approval-waiting steps, abandoned attempts and claim-integrity mismatches.


## Automation execution trace diagnostics (December 2026)

- [x] Preserve queue creation, claim, workflow handoff and dead-letter timestamps as distinct chronological run-timeline events; do not infer missing transitions.
- [x] Return workspace-scoped signal correlation/causation, dispatch, agent-run and Workflow SDK identifiers as a compact trace context.
- [x] Expose trace context in run history with a copy action while keeping payloads, step inputs, credentials and lease tokens out of the response.
- [x] Add timeline tests for the full dispatch lifecycle and dead-letter error attribution.
- [ ] Verify trace correlation and event ordering against Neon Preview fixtures covering dispatch retries, failed handoffs and completed workflow runs.


## Automation dispatch recovery operations (December 2026)

- [x] Add bounded selection validation for batch replay (unique positive safe-integer IDs, maximum 25) with unit coverage.
- [x] Add an owner/admin API operation that locks selected rows in stable order, verifies workspace ownership and dead-lettered state, and replays the complete batch atomically.
- [x] Record one workspace activity event per replayed dispatch in the same transaction, including prior status, attempt count and batch size.
- [x] Add operator selection, select-all-dead-lettered, clear and batch replay controls while retaining single-dispatch replay/cancel operations.
- [x] Add PostgreSQL integration coverage for mixed-status rollback, cross-workspace IDs, concurrent replay attempts and activity-event atomicity; verified against the CI PostgreSQL service.
- [ ] Verify replay behavior against a Neon Preview workspace with real dead-lettered dispatch fixtures.


## Automation step approval operations (December 2026)

- [x] Add owner/admin approval and rejection controls directly to workflow steps awaiting a decision in run history.
- [x] Bind decisions to the exact automation, immutable run and step identifiers; keep optional comments bounded to 2,000 characters.
- [x] Refresh persisted run history after a decision and surface server-side authorization, expiry, separation-of-duties and transition conflicts without optimistic status changes.
- [ ] Add browser-level coverage for approval/rejection interactions, disabled/busy states and separation-of-duties conflict feedback.


## Automation run latency diagnostics (December 2026)

- [x] Calculate signal-to-queue, per-dispatch queue wait, claim-to-handoff, run execution and end-to-end durations from persisted timestamps.
- [x] Keep missing or reversed timestamp intervals unavailable; never substitute current time or infer completion.
- [x] Display dispatch-level timings separately so retries are not collapsed into a single aggregate.
- [x] Add unit coverage for valid intervals, missing timestamps and reversed intervals.
- [ ] Verify latency values against Neon Preview fixtures containing queued, retried, handed-off and completed runs.


## HTTP monitor hysteresis (December 2026)

- [x] Add persisted consecutive failure and recovery counters to HTTP monitor state, with database bounds and Drizzle schema alignment.
- [x] Add configurable failure/recovery thresholds (1–10 consecutive checks) to the automation editor; preserve existing behavior with a default threshold of one.
- [x] Apply hysteresis to incident transitions while retaining raw observations in monitor history and exposing effective state/streaks in signal payloads.
- [x] Add unit coverage for threshold crossing, recovery confirmation, flapping and invalid persisted/configured values.
- [ ] Extend the same state machine to DNS/TLS monitors and verify transition behavior against a migrated Neon Preview database.


## DNS/TLS monitor hysteresis (December 2026)

- [x] Apply the persisted consecutive failure/recovery state machine to DNS and TLS probes.
- [x] Expose independent 1–10 failure and recovery thresholds in DNS/TLS automation configuration, retaining immediate-transition defaults for existing definitions.
- [x] Preserve raw probe observations in monitor history and publish effective state plus streak counters in incident and signal payloads.
- [x] Keep DNS record-change events independent from DNS probe-health incidents.
- [x] Extend DNS/TLS parser tests for backward-compatible defaults, threshold bounds and record-type normalization.
- [x] Add PostgreSQL-backed DNS/TLS worker integration coverage for persisted state, incident open/recovery, raw history, durable signals and dispatches.
- [ ] Verify DNS/TLS probe transitions against an isolated migrated database fixture; no hosted preview environment is required for the local/CI integration suite.
- [x] Implement stale-monitor detection and operational alert lifecycle with recovery using the existing worker-alert reconciliation and notification outbox.
- [x] Add maintenance-window and quiet-period diagnostics with active reasons, workspace/automation scope, expiry and separate notification/escalation effects in operator health output.


## Monitor freshness diagnostics (December 2026)

- [x] Add workspace-scoped active HTTP/DNS/TLS monitor freshness diagnostics to the owner/admin worker-health snapshot.
- [x] Distinguish never-checked monitors from checks overdue beyond the greater of twice the monitor interval or twice the configured scheduler cadence.
- [x] Persist a dedicated monitor activation timestamp; definition edits no longer restart first-check grace, and pause/resume establishes a new activation window (migration 0099).
- [x] Surface bounded stale-monitor detail rows in the Automations worker-health panel without exposing monitor payloads or cross-workspace records.
- [x] Add a deduplicated workspace-scoped stale-monitor worker alert with bounded monitor details, transactional notification outbox delivery, recovery and PostgreSQL integration coverage.
- [x] Cover active suppression scope and expiry in the PostgreSQL-backed worker-health integration test; stale thresholds continue to incorporate the configured scheduler cadence.


## Monitor freshness diagnostics (December 2026)

- [x] Add workspace-scoped active HTTP/DNS/TLS monitor freshness diagnostics to the owner/admin worker-health snapshot.
- [x] Distinguish never-checked monitors from checks overdue beyond the greater of twice the monitor interval or twice the configured scheduler cadence.
- [x] Surface bounded stale-monitor detail rows in the Automations worker-health panel without exposing monitor payloads or cross-workspace records.
- [x] Add a deduplicated workspace-scoped stale-monitor worker alert with bounded monitor details, transactional notification outbox delivery, recovery and PostgreSQL integration coverage.
- [ ] Verify stale-monitor alert severity and notification suppression behavior against an isolated Neon Preview workspace; the current threshold intentionally incorporates the deployed scheduler cadence.


## Interface refinement (December 2026)

- [x] Preserve the current landing hero composition while tightening its copy and removing dash based phrasing.
- [x] Make landing navigation open on hover for pointer devices, remain click operable on touch, close on pointer exit and Escape, and close after section navigation.
- [x] Strengthen the landing navigation glass treatment and align dropdowns with their trigger across desktop and mobile layouts.
- [x] Replace the static platform module card grid with an interactive Signals, Agents, Automations and Governance walkthrough that explains each capability and its operational outputs.
- [x] Trigger section and workflow-step reveals once on actual viewport entry through IntersectionObserver, with reduced-motion support and no pre-entry view-timeline progress.
- [x] Keep the marketing page server rendered and isolate navigation and operating model interactions into focused client components.
- [x] Refine the authenticated workspace header, grouped navigation and shared surface contrast.
- [x] Constrain account and workspace menus to the viewport and enable Radix collision padding.
- [x] Fix DNS/TLS worker integration import resolution and the recurring maintenance fixture date type exposed by CI.
- [ ] Verify landing navigation, module selection, account menus and responsive layouts in a real browser at desktop, tablet and mobile widths.



## Landing interaction refinement (December 2026)

- [x] Remove the illustrative-data chip and visible/screen-reader drag instruction from the hero preview without removing the interactive cards or their individual accessible labels.
- [x] Reduce the hero headline scale and weight to improve proportion and readability.
- [x] Expand the shared landing content width from 1320px to 1440px while preserving responsive gutters.
- [x] Increase navigation translucency and backdrop blur so the sticky glass surface visibly separates from scrolling content.
- [x] Replace view-timeline progress effects with one-time IntersectionObserver entry transitions; content remains visible after entering and reduced-motion preferences are respected.
- [x] Automatically cycle the Signals, Agents, Automations and Governance tabs every 3.6 seconds, reset the timer after manual selection, and provide pause/resume controls.
- [x] Pause automatic tab rotation while the operating model is hovered or keyboard-focused; honor the system reduced-motion preference.
- [x] Add regression coverage for removed hero labels and the operating-model rotation control.
- [ ] Verify the landing page visually in a real browser at desktop, tablet and mobile widths, including glass blur, section entry timing and automatic tab rotation.

## Landing hero interaction and visual refinement (December 2026)

- [x] Preserve the existing hero composition and replace the static preview with a more detailed illustrative workspace view, including operational metrics, sparkline trends, execution history and review states.
- [x] Animate five floating workspace events into their resting positions on page load, then transition into a restrained floating motion.
- [x] Make floating events directly draggable with pointer capture, bounded movement and animated snapback on release.
- [x] Add unit coverage for rendered activity cards, drag origin preservation and movement bounds.
- [x] Add hover, focus and selected states with scale, contrast, depth and contextual detail for each floating event.
- [x] Make the execution activity, approval state, source signal, verified outcome and monitor recovery independently explorable.
- [x] Remove editorial section numbering and decorative section labels from the landing page while retaining meaningful product and workflow labels.
- [ ] Verify drag, snapback, hover, keyboard interaction and responsive card placement in a real browser at desktop, tablet and mobile widths.


## Landing rendering and glass-layer reliability (December 2026)

- [x] Keep structural landing sections visible independently of reveal observers; animate only their content so a missed callback cannot hide an entire section.
- [x] Lower the reveal threshold for reliable partial viewport entry and add a bounded recovery path for browsers that expose but fail to deliver IntersectionObserver callbacks.
- [x] Move navbar glass treatment to a dedicated pseudo-element layer with its own translucent surface, backdrop blur and saturation, keeping navigation content above the glass layer.
- [x] Extend the operating-model server-render regression test to assert the section and its exact heading are present in rendered markup.
- [x] Keep manual pause state independent from the operating-system reduced-motion preference, and expose the system-disabled state without allowing a misleading resume action.
- [ ] Verify navbar blur and operating-model visibility in a real browser at desktop, tablet and mobile widths.


## Automation action contracts and autonomy enforcement (December 2026)

- [x] Extend each registered action with required workspace capabilities, versioned input/output schemas, approval policy and idempotency classification.
- [x] Validate adapter outputs against strict action-specific contracts before durable checkpoints are written; reject undeclared fields, invalid counts, unexpected states and malformed identifiers.
- [x] Validate optional research evidence references for positive safe integers and uniqueness before a workflow definition can be persisted.
- [x] Centralize role-to-capability mapping and action policy evaluation for autonomy mode, capability grants, approval state, runtime adapter availability and idempotency guarantees.
- [x] Apply the policy evaluator inside the locked step-claim transaction so persisted workflow metadata cannot grant capabilities or bypass runtime policy.
- [x] Keep external publishing reserved and fail closed; do not enable bounded-autonomous or restricted execution merely because their policy modes are representable.
- [x] Add unit coverage for role capabilities, autonomy decisions, approval requirements, adapter availability, catalog immutability and strict output contracts.
- [ ] Verify the expanded catalog and policy enforcement against a migrated Neon Preview dataset with read, write, rejected approval, expired approval and cross-role fixtures.


## Research monitor signal filtering (December 2026)

- [x] Add optional exclusion keywords to research monitor conditions so known-noise entries are filtered before signal and dispatch creation.
- [x] Define deterministic precedence: positive any/all matching must succeed first, then any matching exclusion blocks the entry.
- [x] Validate exclusion arrays, term bounds and match policy at the authenticated automation-definition API boundary; normalize legacy definitions to empty exclusions.
- [x] Restore exclusion settings when editing definitions and preserve them in immutable automation versions.
- [x] Add regression coverage for matching precedence, all-mode exclusions and malformed exclusion policies.
- [ ] Verify the new monitor editor and filtering behavior against an isolated migrated workspace with matching and excluded research fixtures.


## Research monitor baselines and quiet periods (December 2026)

- [x] Persist a per-automation/source baseline cursor with the automation version that established it.
- [x] Persist observed entry fingerprints so unchanged research results do not repeatedly emit signals.
- [x] Support first-scan baseline suppression or explicit first-scan triggering, and reset the baseline when the automation definition version changes.
- [x] Add a configurable per-source quiet period (0–10,080 minutes) with transactional cursor locking so concurrent ingestion runs cannot bypass suppression.
- [x] Expose baseline and quiet-period controls in the automation editor and validate them at the API boundary.
- [ ] Verify first-scan, changed-entry, quiet-period expiry and concurrent-run behavior against an isolated migrated PostgreSQL workspace.
- [x] Prune stale observation fingerprints in bounded batches after 90 days, with an integration test covering cleanup.


## Research monitor lifecycle visibility (December 2026)

- [x] Persist cumulative observed-entry, initial-baseline and quiet-period suppression counters on each automation/source cursor.
- [x] Persist last scan and last quiet-period suppression timestamps for operational inspection.
- [x] Return version-aware baseline state, current quiet-period expiry and monitor counters from the authenticated automation API.
- [x] Display baseline readiness, quiet-period status, scan volume, suppression totals and last signal/scan timestamps in each research monitor card.
- [x] Show the five most recent detected research matches in each monitor card using workspace-scoped signal history.
- [x] Persist baseline observations and quiet-period suppressions as ignored lifecycle signals, with bounded recent activity visible in monitor cards.
- [x] Cover baseline and quiet-period lifecycle event persistence in PostgreSQL integration tests.
- [x] Expose bounded event evidence (source, ingestion run, external entry ID, content fingerprint, match outcome and decision reason) through the workspace-scoped automation API.
- [x] Add per-event inspection in research monitor cards and verify persisted evidence fields for baseline, detected and quiet-period events.
- [x] Add workspace-authorized cursor pagination for older research monitor lifecycle events, with a fixed 25-event page size and stable timestamp/UUID ordering.
- [x] Connect the monitor activity panel to incremental older-event loading and cover multi-page cursor continuity and duplicate-free boundaries in PostgreSQL integration tests.
- [x] Preserve PostgreSQL microsecond timestamp precision in keyset cursors and add a matching integration fixture so events within the same millisecond cannot be skipped.
- [x] Correlate research lifecycle signals with their durable dispatch records and automation/agent execution records in both the initial monitor summary and paginated activity API.
- [x] Join the persisted research ingestion run by workspace, source and run ID; expose ingestion status, item count, error and Workflow run metadata in monitor event inspection.
- [x] Add composite indexes for workspace/signal/automation trace joins on dispatch and automation-run records, with migration 0089 aligned to Drizzle schema.
- [x] Show dispatch state, attempts, handoff/dead-letter timestamps, execution status and correlation/causation IDs in event inspection; explain baseline and quiet-period events that correctly have no dispatch.
- [x] Extend PostgreSQL integration coverage to assert baseline events have no dispatch, detected events link to a queued dispatch, and the dispatch signal can be followed through an automation run to its agent run.
- [x] Scope matched-signal idempotency to the immutable automation definition version so `emit_existing` re-evaluates unchanged entries after definition edits; cover version transition and same-version deduplication in PostgreSQL integration tests.
- [x] Persist the immutable definition version on matched, baseline and quiet-period lifecycle events; return and display it in both recent and paginated event inspection.
- [x] Fingerprint the adapter body hash together with title, description and summary so metadata-only changes to matcher inputs are detected.
- [x] Restore the 20-dispatch-per-automation-per-ingestion-scan admission bound and leave overflow entries unobserved so later scans can process them.
- [x] Persist quiet-period denial events even when an entry fingerprint is unchanged, so version-reset and newly qualifying matches remain auditable.
- [x] Preserve exclusion terms losslessly with one term per line, including literal commas, and reject more than 20 terms without truncation.
- [x] Keep source cursor selection keyed by automation and configured source; suppress stale quiet-period state when the definition version changes.
- [x] Refresh enriched automation state after definition/status mutations and reset paginated activity when the recent-event window is refreshed.
- [x] Reject impossible calendar dates, invalid clock times and invalid UTC offsets in activity cursors before issuing timestamp casts.
- [x] Add a composite activity-history index aligned with workspace, automation, trigger type and descending timestamp/ID pagination.
- [x] Preserve exclusion match policy when editing and reject more than 20 exclusion terms without truncation.
- [x] Extend PostgreSQL integration tests to verify durable baseline and quiet-period counters.
- [x] Extend monitor event inspection with dispatch lifecycle timestamps, next retry eligibility, agent attempt budgets, execution duration, terminal result summary and Workflow trace ID; keep all linked records workspace-scoped.
- [ ] Verify the monitor lifecycle panel in a real browser and inspect API query performance with a populated workspace.


## Automation dispatch attempt history (December 2026)

- [x] Persist one immutable attempt record per actual worker claim, including attempt number, claim token, start/completion timestamps, duration, terminal classification, error code and Workflow run ID.
- [x] Distinguish successful handoffs, retryable failures, dead-lettered failures and abandoned claims without treating workspace pause holds as delivery attempts.
- [x] Close expired claim leases as abandoned before recording a replacement attempt, preserving the history of worker crashes and lease recovery.
- [x] Keep lifetime attempt numbering monotonic across operator replays while separately recording the retry-budget attempt number, so resetting the budget never overwrites or collides with prior history.
- [x] Guard attempt finalization with the original claim token so an expired worker cannot overwrite the outcome recorded by a replacement worker.
- [x] Expose the latest bounded attempt history in research-monitor event inspection, including timing, failure reason and Workflow linkage.
- [x] Add PostgreSQL integration coverage for successful handoff, retryable enqueue failure, non-retryable dead-lettering and expired-lease recovery.
- [ ] Verify attempt history and query performance against a populated Neon Preview workspace.

- [x] Persist the workspace-scoped agent run ID on each dispatch attempt as soon as the run is found or created, so failed workflow handoffs remain traceable to the exact agent execution.
- [x] Enforce the dispatch-attempt-to-agent-run relationship with a composite workspace foreign key and add an index for execution trace lookups.
- [x] Expose the linked agent run ID alongside workflow run IDs in initial and paginated monitor history; cover both successful and failed handoff correlation in PostgreSQL integration tests.
- [x] Preserve each retrying attempt's scheduled retry timestamp in the immutable attempt history and show it in monitor inspection, rather than exposing only the dispatch's mutable next-available time.
- [x] Enforce a database invariant that only retrying attempts carry a scheduled retry timestamp, preventing stale or contradictory retry metadata.

- [x] Assemble a unified monitor execution timeline from persisted signal, ingestion, dispatch, attempt, retry and agent lifecycle records, with deterministic timestamp/sequence ordering and bounded per-run event reads.
- [x] Include the individual attempt's Workflow run and correlated agent run in the timeline, rather than showing only the dispatch's latest handoff.
- [x] Scope dispatch-claim fairness integration fixtures to their own workspaces so concurrently running PostgreSQL suites cannot claim unrelated queued work.

- [x] Calculate per-stage monitor timeline latency for signal-to-dispatch queueing, research ingestion, dispatch queue wait, dispatch claim-to-handoff, individual dispatch attempts and agent execution; keep unavailable or inconsistent intervals from appearing as fabricated negative durations.
- [x] Display stage durations inline in the monitor execution timeline and include ingestion Workflow correlation in the completion detail.
- [x] Extract duration handling into a shared utility and cover exact milliseconds, missing boundaries, reversed timestamps and invalid dates.


## Dispatch retry trajectory diagnostics (December 2026)

- [x] Reconstruct the bounded retry trajectory from immutable attempt records, separating successful deliveries, retryable/terminal failures and abandoned worker leases.
- [x] Quantify active attempt time, scheduled backoff and observed waiting after retry eligibility without treating missing or inconsistent timestamps as measured time.
- [x] Expose the retry trajectory in monitor event API responses and the unified execution timeline, including the latest failure code.
- [x] Clearly label truncated history when a dispatch has more lifetime attempts than the latest eight retained in the monitor detail response.
- [x] Add unit coverage for successful retry recovery, terminal failure, abandoned leases, backoff/wait calculations, invalid timestamps and empty histories.


## Dispatch failure phase attribution (December 2026)

- [x] Classify known dispatch error codes into capacity, workflow handoff, automation configuration, persistence and worker-lease failure phases.
- [x] Provide phase-specific operator investigation guidance without implying that replay is always safe.
- [x] Expose dispatch-level and attempt-level failure attribution in monitor activity responses.
- [x] Display failure phase, summary and suggested investigation beside the relevant dispatch and attempt history.
- [x] Preserve an explicit unclassified fallback for new or unknown error codes.
- [x] Extend attribution to agent workflow and provider failures, including lost leases, invalid checkpoints, provider requests and disallowed automation actions.
- [x] Surface agent-run failure attribution in the execution panel using the same phase taxonomy.
- [x] Add unit coverage for known categories, unknown codes and absent failures.


## Dispatch and monitor correctness hardening (December 2026)

- [x] Persist dispatch attempt durations as PostgreSQL BIGINT and use bigint arithmetic when closing expired leases, preventing overflow for long-running or orphaned claims.
- [x] Derive attempt duration from persisted started_at/completed_at timestamps rather than an in-memory worker clock, keeping the audit ledger internally consistent after worker recovery.
- [x] Settle dispatch state and its attempt outcome in one database transaction for successful handoff, retry, dead-letter and existing-run recovery paths; roll back both if attempt settlement fails.
- [x] Preserve the external Workflow run ID in the attempt record when later workflow-ID persistence detects a conflict.
- [x] Delete provisional attempt records inside the same transaction that releases a claim because the workspace was paused.
- [x] Enforce max_attempts during expired-lease recovery; atomically dead-letter exhausted claims and close their final started attempt instead of reclaiming indefinitely.
- [x] Reconstruct historical claim and handoff timestamps from persisted attempt records when dispatch lease fields have been cleared.
- [x] Keep emit-existing monitor baselines incomplete when the per-scan dispatch cap leaves previously observed entries unprocessed; later scans drain the remaining version-specific matches.
- [x] Add PostgreSQL regression coverage for bigint lease durations, retry-cap exhaustion, workflow-ID retention, persisted attempt duration consistency and capped baseline draining.


## Dispatch replay lineage (December 2026)

- [x] Project durable replay audit events into the workspace dispatch queue with replay count, most recent replay timestamp and actor attribution.
- [x] Add a partial workspace/entity/time index for replay-event lookups so queue lineage remains bounded and indexed as the activity ledger grows.
- [x] Keep replay lineage derived from immutable workspace-scoped activity events rather than introducing a second mutable replay counter.
- [x] Extend PostgreSQL integration coverage to verify replay metadata is visible immediately after an atomic batch replay.

- [x] Include immutable operator dispatch-replay audit events in the monitor execution timeline, with replay timestamp, prior attempt count, batch size and actor attribution.


## Dispatch claim integrity diagnostics (December 2026)

- [x] Compare active dispatch claim tokens with the durable started-attempt ledger in the workspace worker-health snapshot.
- [x] Report both directions of claim/attempt mismatch, recent abandoned dispatch attempts and oldest abandonment age.
- [x] Surface dispatch integrity anomalies separately from stale-lease counts and dead-letter backlog in the owner/admin worker panel.
- [x] Add PostgreSQL integration coverage with mismatched active claims, orphaned started attempts and an abandoned lease.
- [x] Add partial workspace-scoped indexes for started-attempt token matching and abandoned-attempt age aggregation (migration 0093).
- [ ] Verify dispatch claim-integrity diagnostics against a populated Neon Preview workspace.


## Dispatch worker alert lifecycle (December 2026)

- [x] Add a critical workspace alert for dispatch claim/attempt-ledger mismatches in both directions.
- [x] Add a configurable rolling one-hour abandoned-dispatch-attempt alert with 24-hour context and severity escalation.
- [x] Route both signals through the existing deduplicated open/update/recover/reopen lifecycle and notification outbox.
- [x] Add policy tests for threshold bounds, anomaly classification and severity escalation.
- [x] Add PostgreSQL integration coverage for alert creation, one-time notifications and recovery after the underlying dispatch state is repaired/ages out.
- [ ] Verify alert delivery and recovery against a populated Preview workspace.


## Dispatch recovery visibility

- [x] Add snapshot-consistent recovery classification for ready, scheduled, active-lease, expired/reclaimable, retry-exhausted, replay-required, paused, completed and cancelled dispatches.
- [x] Show the recovery classification beside each dispatch's durable attempt trajectory in the Automations queue.
- [x] Cover retryable and exhausted expired leases, due and scheduled work, active claims, dead letters, and paused queued/claimed work in PostgreSQL integration tests.

- [x] Align queue recovery classification with the worker's shared lease duration and identify claimed rows missing either lease timestamp or fencing token.
- [x] Distinguish expired claims with an existing agent/workflow handoff from ordinary expired leases, and test that the retry-cap state retains precedence.

- [x] Preserve durable dispatch-attempt history when a workspace pause releases a claimed dispatch; mark the attempt abandoned, record duration and reason, and refund only the retry-budget counter.
- [x] Add PostgreSQL worker integration coverage for the real pause-after-claim race, attempt audit retention, retry-budget refund, and successful execution after resume.

- [x] Cover pause-after-claim during expired-lease recovery, proving only the current paused attempt is refunded while previously consumed retry budget remains accounted for.

- [x] Add PostgreSQL integration coverage for ambiguous workflow-start outcomes: retryable enqueue failure followed by deterministic hook conflict, persisted workflow-run reconciliation, and no duplicate logical execution.

- [x] Normalize non-hook workflow-start exceptions to the bounded retryable enqueue-failure path, preserving the original exception as its cause so ambiguous transport outcomes are reconciled by the deterministic hook token rather than immediately dead-lettered.

- [x] Add owner/admin operator-confirmed reconciliation for expired workflow handoffs with an unresolved started attempt: database-time lease validation, dispatch/agent-run locking, workflow-ID uniqueness checks, atomic attempt and dispatch settlement, claim-token fencing, and durable activity audit.
- [x] Add dispatch queue controls that require an operator-supplied verified workflow run ID and explain the provider-side verification requirement.
- [x] Add PostgreSQL integration coverage for successful reconciliation, concurrent conflicting submissions, and rejection of an unexpired claim.
- [x] Surface handoff reconciliation audit count, latest timestamp and operator in the dispatch queue after refresh.
- [x] Prevent retry-cap lease cleanup from dead-lettering an expired claim whose started attempt is already linked to an agent/workflow run; preserve it for operator reconciliation and prioritize that recovery state in the queue read model.
- [x] Keep operator handoff reconciliation available for eligible expired claims even while the workspace pause overlay is active; verify the action eligibility independently from the held display state.


- [x] Make operator handoff reconciliation safe to retry after a committed transaction with a lost HTTP response; return the persisted result for the same workflow ID, reject a different ID, and preserve a single audit event.

- [x] Add workspace-scoped, read-only Workflow SDK run verification to dispatch operations and the queue UI; distinguish terminal status, expired data, missing runs and provider outages without changing execution state.

- [x] Add bounded provider-backed workflow lifecycle reconciliation to the automation worker: repair stale active agent-run records from authoritative terminal workflow status, clear leases/outbox state, append timeline/activity/trusted lifecycle events atomically, and fence concurrent updates by workspace/run/workflow identity.
- [x] Preserve non-terminal and ambiguous provider outcomes (`running`, missing, expired, unavailable and unknown) without mutating local execution state; cover terminal outcomes, provider outages, idempotency and concurrent observations with PostgreSQL integration tests.
- [ ] Configure and verify a higher-frequency external scheduler for the authenticated automation worker endpoint; the built-in Hobby cron remains daily.

- [x] Make provider workflow reconciliation fair under backlogs: persist the last provider inspection timestamp, prioritize never-inspected/oldest-checked runs, atomically claim each provider inspection to prevent duplicate concurrent reads, back off repeated checks for 60 seconds (including after a worker crash), and index the partial active-workflow queue without mutating agent-run activity timestamps.
- [x] Cover multi-batch backlog rotation and provider-outage backoff with PostgreSQL integration tests.

- [x] Persist workflow provider inspection outcomes independently of agent execution status; expose active-run inspection freshness and provider failures in the worker health snapshot.
- [x] Add durable, deduplicated workflow reconciliation backlog and provider-unavailable alerts with notification delivery, recovery transitions, bounded configuration and PostgreSQL integration coverage.


- [x] Add a bounded worker stage that repairs missing Workflow IDs only when the linked agent-run timestamp proves the ID was persisted during that exact attempt; include expired-lease abandonments, preserve ordinary retry history, never overwrite conflicts, and write an activity audit event transactionally.
- [x] Expose repairable and conflicting dispatch-to-agent Workflow links in the workspace worker health snapshot, alert lifecycle and owner/admin panel.
- [x] Cover abandoned-handoff repair, attempt-specific timestamp fencing and preservation of ordinary retry history, conflict preservation, concurrent idempotency and health diagnostics with PostgreSQL integration tests.
- [x] Add an immutable database-enforced first-persisted timestamp for agent Workflow IDs (migration 0096), so dispatch-attempt recovery can prove which attempt performed the handoff without relying on mutable agent-run activity timestamps.


## Legacy dispatch Workflow-link evidence

- [x] Add an owner/admin-only reconciliation operation for pre-0096 attempt links when the linked agent run already stores the authoritative Workflow ID.
- [x] Verify the exact existing ID against the Workflow provider before mutation; reject missing, expired, unavailable and unknown provider states.
- [x] Revalidate workspace/dispatch/attempt/agent-run lineage under locks, update only the attempt link, and record actor-attributed audit metadata.
- [x] Preserve legacy timestamp uncertainty: never infer the original link time, mutate the agent-run link, change dispatch status or replay execution.
- [x] Add owner/admin queue controls that expose only legacy attempts with an existing agent-run Workflow ID and missing immutable timestamp; require provider verification before linking.


- [x] Preserve up to three eligible legacy Workflow-link candidates per dispatch even when they fall outside the five-attempt recent-history window.
- [x] Include linked agent-run status and created/started/finished timestamps as clearly labelled investigation context, without presenting them as proof of the original Workflow-link time.
- [x] Add PostgreSQL coverage for an older-than-window legacy attempt remaining visible with its contextual evidence.

- [x] Reject duplicate attempt-level ownership of a legacy Workflow run ID and cover competing cross-dispatch repairs under PostgreSQL row-lock serialization.


- [x] Enforce globally unique provider Workflow ownership across dispatch-attempt rows with a partial unique index; fail migration explicitly if legacy duplicate ownership needs manual reconciliation.
- [x] Align historical legacy Workflow-link recovery visibility with the mutation service's allowed dispatch states, retaining terminal dispatch history without advertising an invalid recovery action.
- [x] Add PostgreSQL concurrency coverage for the database uniqueness boundary and integration coverage for terminal-dispatch recovery visibility.

## Dispatch-to-agent lineage investigation

- [x] Add a workspace-scoped read model correlating dispatch records, attempt ledger entries, agent lifecycle timestamps, sequenced agent-run events, persisted provider observations and actor-attributed activity audit entries.
- [x] Label evidence by authority; distinguish immutable first-persisted Workflow-link timestamps from mutable agent lifecycle context and persisted provider observations from live lookups.
- [x] Report attempt/agent Workflow ID conflicts, missing agent-run references and one-sided Workflow links without silently preferring an identifier or inventing a mismatch timestamp.
- [x] Add a bounded 50-entry cursor-paginated timeline API and an operator investigation panel in the dispatch queue; omit arbitrary agent event payloads.
- [x] Add PostgreSQL integration coverage for mixed evidence, identifier conflicts, payload omission, cursor pagination and workspace isolation, plus cursor validation unit tests.

## Dispatch recovery review corrections (December 2026)

- [x] Make abandoned-attempt alerts cause-neutral: a pause-triggered abandonment is not mislabeled as a lost worker lease, and the alert directs operators to the recorded reason.
- [x] Scope PostgreSQL pause-race test triggers to their own fixture workspace so concurrent integration fixtures cannot be paused as a side effect.
- [x] Correct worker-health documentation: unresolved external handoffs are preserved for operator reconciliation even when the retry budget is exhausted; ordinary expired claims still dead-letter at the cap.
- [x] Add regression assertions for cause-neutral alert wording and keep both pause-race integration cases isolated.

## Dispatch worker concurrency and integration isolation (December 2026)

- [x] Acquire multi-workspace execution-control advisory locks in ascending workspace ID order to prevent cross-batch lock-order deadlocks.
- [x] Add a PostgreSQL concurrency test for overlapping multi-workspace claim batches, asserting unique claims and complete dispatch coverage.
- [x] Isolate queue snapshot integration assertions from concurrent global SKIP LOCKED workers by holding fixture dispatch row locks during the read.


## Dispatch queue snapshot integration isolation (December 2026)

- [x] Replace fixture dispatch-row locks with workspace execution pause established before fixture dispatch insertion, preventing global worker claims without conflicting with foreign-key KEY SHARE locks.
- [x] Keep queue-health count assertions against the paused workspace and assert the read model's explicit held-by-pause recovery state for queued and claimed rows.


## Workflow handoff pause fencing (December 2026)

- [x] Recheck durable workspace execution control under the shared advisory lock immediately before external Workflow start/recovery, after the idempotent agent run has been linked.
- [x] Fence the handoff against replaced claim tokens; on a committed pause, release the claim, retain the abandoned attempt and agent-run lineage, and refund only that claim's retry-budget slot.
- [x] Add PostgreSQL integration coverage for pause after agent-run linkage but before Workflow start, proving no external handoff occurs and resume recovers the same agent run.


## Workflow handoff claim-token fencing (December 2026)

- [x] Correct PostgreSQL bigint/string expectations in the pause-before-handoff integration assertions.
- [x] Add an integration race that replaces the dispatch claim after agent-run linkage and proves the stale worker neither starts a Workflow nor releases or mutates the replacement claim/attempt.


## Atomic dispatch lineage persistence (December 2026)

- [x] Link the current started dispatch attempt to the idempotent agent run inside the same transaction that creates or loads the run.
- [x] Lock and validate the attempt row against the current claim token; reject conflicting non-null agent-run ownership instead of overwriting it.
- [x] Roll back newly created conversation/run/events/outbox/automation-run records if the attempt link cannot be committed, eliminating unlinked orphan runs in the normal creation path.
- [x] Retain bounded legacy link repair for historical records and executions interrupted before this transaction boundary was introduced.


## Ambiguous handoff retry recovery (December 2026)

- [x] Add an owner/admin operation to requeue an exhausted expired handoff only when the current started attempt is linked to an unlinked agent run.
- [x] Reuse the deterministic agent-run Workflow hook token; limit automatic retry to 27 days after agent-run creation inside the provider's 30-day retention window.
- [x] Restore exactly one retry-budget slot while preserving lifetime attempt numbering, the abandoned attempt record and actor-attributed audit evidence.
- [x] Fence the operation against active leases, workspace pause, existing Workflow links, missing attempts and expired hook-token retention.
- [x] Expose the narrowly eligible action in the dispatch queue and add PostgreSQL coverage for concurrent operator requests, budget reuse, retention expiry and pause enforcement.


## Provider lifecycle lease fencing (December 2026)

- [x] Require provider-terminal reconciliation to recheck the current execution lease expiry in the locked terminal update, preventing an older Workflow observation from clearing a replacement execution's active lease.
- [x] Preserve the provider's observed status separately from the agent's terminal outcome in run timeline and activity evidence.
- [x] Add PostgreSQL regression coverage for active replacement-lease protection and provider/agent status distinction.


## Agent Workflow handoff ownership (December 2026)

- [x] Use a deterministic 30-day Workflow hook token for ordinary agent dispatch so ambiguous start outcomes recover the provider's existing Workflow ID.
- [x] Exclude agent runs with a persisted Workflow ID from replacement dispatch; reconcile their provider state before selecting new work.
- [x] Run bounded provider lifecycle reconciliation for ordinary agent runs as well as automation-backed runs.
- [x] Add PostgreSQL coverage proving ordinary agent runs without an automation-run row are still reconciled.


## Agent Workflow recovery investigation (December 2026)

- [x] Add a read-only investigation projection to authenticated agent-run detail and the active agent-run list, correlating local status, provider observation, execution lease and sequenced event evidence; bound list evidence to the latest 100 events per run.
- [x] Distinguish missing/expired provider history, provider outages, active provider execution, provider completion without an agent result, terminal provider/local disagreement, unlinked handoffs and approval waits.
- [x] Summarize model, tool, checkpoint and terminal-event evidence without using arbitrary event payloads or inferring success from partial activity.
- [x] Keep every ambiguous path explicitly non-replayable; the projection does not mutate execution state or authorize recovery.
- [x] Add unit coverage for evidence classification, lease state, provider ambiguity, approval waits and locally settled runs.
- [x] Correct the exact-handoff concurrency integration fixture to use a genuinely expired claim lease.
- [x] Pause the workspace in the provider-ID conflict integration fixture before inserting dispatch attempts, preventing global SKIP LOCKED workers from racing its foreign-key locks.


## Agent Workflow operator dispatch recovery (December 2026)

- [x] Add an owner/admin-only recovery endpoint for agent runs failed specifically by exhausted Workflow enqueue attempts.
- [x] Reuse the original deterministic Workflow hook token; limit recovery to 27 days inside the 30-day provider hook retention window.
- [x] Revalidate run status, exact failure reason, missing Workflow link, cancellation/lease absence, outbox exhaustion and idle claim state under database locks.
- [x] Reopen the existing outbox record and queue the same agent run; do not create a replacement run or workflow identity.
- [x] Require a caller idempotency key, serialize concurrent requests, replay committed results and write actor-attributed activity plus run timeline audit events.
- [x] Surface database-derived recovery eligibility in active-run and run-detail investigation projections, including eligible failed runs in the bounded run list.
- [x] Add an owner/admin-only recovery card to the agent workspace, retain the request idempotency key across ambiguous HTTP failures, and refresh recovery candidates after a run settles.
- [x] Cover concurrent idempotency, single audit, outbox reopening, hook-retention expiry, existing Workflow links, active outbox claims and workspace isolation with PostgreSQL integration tests.


## Agent Workflow recovery outcome observability (December 2026)

- [x] Project immutable operator dispatch-recovery authorization events into agent-run investigation responses with actor attribution, authorization time and prior dispatch-attempt count.
- [x] Correlate each recovery authorization with the current persisted local execution outcome, terminal timestamp, error/result summary, linked Workflow ID and latest provider observation without conflating handoff with agent success.
- [x] Expose recent recovery outcomes in the owner/admin agent workspace after eligible recovery actions leave the pending-recovery list.
- [x] Omit request idempotency keys from read models and bound list/detail history queries.
- [x] Add a partial workspace/entity/time index for recovery audit lookup (migration 0098), plus unit and PostgreSQL projection coverage.

## Research ingestion concurrency and tenant integrity

- [x] Enforce one active research run per workspace/source with a PostgreSQL partial unique index; fail migration with an actionable diagnostic if legacy duplicate active runs exist; cover concurrent inserts, terminal transitions and cross-workspace independence (CI run #53022409005 passed).
- [x] Fence manual ingestion enqueue-failure settlement by both workspace and active run state so a late failure cannot mutate a terminal or differently scoped record (CI run #53022409005 passed).
- [x] Centralize manual and scheduled ingestion reservation in one transaction-backed service; lock and revalidate the workspace-owned source, enforce the scheduled poll interval, prioritize never-attempted sources in the bounded cron candidate window to prevent starvation, and test concurrent reservation, disablement after preflight, poll-interval enforcement and candidate fairness (CI run #53025301248 passed migrations, typecheck, unit/PostgreSQL tests, production build and Playwright).

## Phase V1.10 — Public API MVP and scalable external access

Issue: [#73 — Establish a versioned public API for external OX clients and integrations](https://github.com/the-mindful-dude/ox/issues/73)

- [ ] Treat OX as both a standalone chat-first product and a capability platform for external software, agents and future clients.
- [ ] Define a versioned public API and stable resource contracts for conversations, messages, runs, artifacts and capability discovery.
- [ ] Support authenticated conversation creation/continuation, prompt submission, durable run status/events, cancellation and artifact retrieval.
- [ ] Provide scoped credentials or OAuth, principal/workspace binding, least-privilege scopes and revocation.
- [ ] Reuse the same application use cases and policy enforcement as first-party clients; do not create a second execution engine.
- [ ] Expose capability schemas and availability while rechecking permissions and policy at invocation time.
- [ ] Define idempotency, pagination, payload limits, timeouts, consistent errors, rate limits, quotas and concurrency budgets.
- [ ] Support reliable observation of long-running work through polling and/or signed, retryable webhooks with deduplication and replay protection.
- [ ] Publish OpenAPI documentation, authentication guidance, quickstart examples and an SDK strategy.
- [ ] Design for stateless API instances and durable shared execution; measure before splitting services.
- [ ] Add API contract, authorization, tenant isolation, abuse/rate-limit, idempotency and end-to-end tests.
- [ ] Define contract compatibility, deprecation, observability, retention and operational capacity policies.
- [ ] Do not promise public availability or unlimited throughput before security and capacity gates are met.
