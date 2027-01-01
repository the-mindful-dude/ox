# OX v1 chat experience

## Purpose

The authenticated experience is a conversation with OX. The user should not need to understand the internal module structure to get work done. Chat is the default entry, the prompt composer is the primary control surface, and the agent decides which authorized capabilities are relevant to the request.

This document defines the experience and interaction boundaries. It does not claim that the described UI has already been implemented.

## Entry state

- Present a quiet, minimal authenticated screen.
- Anchor the composer near the bottom of the available viewport.
- Make the composer the dominant action; avoid dashboard metric grids and unrelated module cards.
- A restrained welcome line or suggested prompt may provide orientation, but must not compete with the composer.
- Keep the existing OX identity and visual language; this is not a copy of another product.

## First-message transition

1. User enters a request in the composer.
2. Client validates basic input and submits through the existing authenticated conversation/run API.
3. Server persists the user message, conversation/run identity and durable dispatch according to existing transaction boundaries.
4. Client transitions to the conversation route using the returned canonical identifiers.
5. The message is rendered exactly once and the run state is restored from the server.
6. Browser reload or navigation restores the same conversation and active run.

The mounted chat client must also synchronize when the canonical conversation route changes without a full remount. History, message and active-run requests are generation-fenced; responses are applied only while their request remains current and the message/run still belongs to the active conversation. Starting a new conversation invalidates outstanding restoration requests before clearing local conversation state.

Do not create a client-only conversation or a second persistence lifecycle. Handle ambiguous request outcomes idempotently.

## Chat layout

- Conversation content is the primary visual layer.
- Composer remains anchored at the bottom, with safe-area and virtual-keyboard handling.
- Header is compact and contains only necessary context and navigation.
- Conversation history is discoverable without a permanent wide sidebar consuming the chat canvas.
- Conversation history is loaded in bounded pages of 30 using a workspace-scoped keyset cursor ordered by `updated_at DESC, id DESC`; the dialog can request older pages without a fixed lifetime history ceiling. Cursor values are validated server-side and responses are private/no-store.
- Contextual artifact detail surfaces retain a clear return path to the originating conversation.
- Avoid redundant workspace labels, oversized page titles and multiple navigation bars.

## Minimal tab navigation

Proposed primary tabs:
- **Chat:** conversations and active agent work.
- **Work:** reports, research artifacts, drafts, approvals and delivered outcomes.
- **Automations:** recurring/event-driven workflows, monitors and run history.

This is a product-level proposal; route mapping must be verified against existing pages and authorization. Existing functionality must remain reachable. Do not create separate top-level tabs for each record type.

## Composer and plus menu

The composer supports multiline input, bounded auto-growth, Enter-to-send / Shift+Enter, keyboard shortcuts, text and binary file attachments, send/stop states, loading/error feedback and accessible focus behavior. Uploads are stored in the workspace-scoped PostgreSQL file store, with five files per request, 5 MB per file, 20 MB per batch and a 100 MB workspace quota. Text files are extracted into the persisted user message with strict encoding and character bounds. PNG, JPEG and WebP files are loaded by the workspace-scoped agent worker and sent as bounded data-URL image inputs through the shared chat-completions contract only after the worker resolves explicit image-input capability metadata from the selected gateway's current model catalog. The catalog exposes `imageInput` as true, false or unknown; model-name guesses and client-supplied capability claims are never trusted. Vercel requests additionally require its documented `providerOptions.gateway.has: ["vision"]` filter, which restricts routing to vision-capable serving providers. Cloudflare requests require explicit positive catalog metadata because this adapter has no equivalent provider filter; unknown and unsupported models are rejected before image bytes are converted into model input. PDFs are parsed in the worker with PDF.js, limited to 25 pages and 30,000 extracted characters, and framed as untrusted document text before model input. Password-protected, malformed, image-only and over-limit documents fail with an explicit extraction error rather than being silently omitted. The worker restores attachments from the latest 80 conversation messages, loads at most 10 files and 20 MB per model request, and explicitly tells the model when older attachments were omitted. Before PDF extraction or image conversion, it rechecks the persisted byte count, SHA-256 digest, filename/content-type agreement and binary signature; corrupted or inconsistent stored content is rejected before inference. Unattached uploads are eligible for cleanup after seven days. The plus menu exposes persisted model preferences, workspace operating instructions and autonomy controls, workspace-scoped connected-account management, and a live agent capability catalog. Operating instructions are bounded to 4,000 characters, stored per workspace and snapshotted into each new run. They are treated as user preferences and cannot override authorization, safety or approval requirements. Observe mode exposes read capabilities only; prepare mode permits only role-authorized internal workspace writes. The worker rechecks current workspace membership and capability/autonomy policy before each tool invocation; external actions remain unavailable and cannot be enabled through preferences. The catalog is projected from the same registered tool definitions used by the agent runtime and labels read versus workspace-write operations using the authenticated workspace role. It is an inspection surface, not an invocation or permission grant. Discovery reads the persisted workspace autonomy mode: Prepare mode distinguishes approval-bound proposals from role restrictions, while Observe mode marks workspace writes as unavailable and keeps them out of model-visible tools. Capability action classification and role authorization are defined by one server policy shared by the catalog and runtime; unknown roles and unclassified capabilities fail closed, and the worker independently rechecks the run lease. Connected-account management includes provider OAuth connection, connection status and role-checked disconnection. Selecting a social account as execution context remains unavailable until the agent runtime defines and enforces an explicit account invocation contract. Research source selection remains unavailable until those resources have chat invocation contracts.

The plus menu groups:
- Attachments and files.
- Research context and sources.
- Connected integrations/accounts.
- Available capabilities/tools.
- Agent/model preferences and operating instructions.
- Autonomy and approval settings where the user has permission.

The agent chooses tools based on intent from the authorized set. The user does not have to select tools for routine requests. The plus menu is for optional context, inspection and configuration—not an authorization bypass. Full agent configuration is available at `/workspace/settings`, where workspace members with the required role can manage model selection, autonomy and operating instructions. The composer retains quick model preferences and links to the full settings page with the current conversation as its return destination. The same settings page includes connected-account inspection and owner/admin connect/disconnect controls, plus granted-scope, credential expiry/revocation and refresh-attempt status. Owners and admins can refresh expiring or expired credentials, and the publishing worker invokes the same refresh service automatically before an approved provider write. The server claims a short database-time lease, decrypts tokens only server-side, performs the provider refresh grant outside database transactions, encrypts rotated tokens before persistence, and commits only while the original lease token remains current. A competing refresh is rejected; OAuth reconnect and account disconnection revoke the old lease so stale completions cannot overwrite replacement credentials. Provider rejection and ambiguous refresh outcomes require reauthorization, while explicit rate limits remain retryable. Success and failure are recorded in the workspace activity audit, including whether the refresh was initiated by a workspace member or publishing worker. Provider-approved account verification remains outstanding, so live publishing readiness is not implied.

## Approval-bound chat actions

Approval-required internal writes are proposed through the normal agent tool loop but are not executed immediately.

- The run enters a persisted waiting_for_approval state and the conversation displays the action name, version, expiry and exact structured input.
- The requester can inspect the proposal but cannot approve it. A different workspace owner or admin must approve or reject it.
- The decision endpoint rechecks membership, role, separation of duties, expiry and the immutable action/input binding. The same checks are repeated by the runtime before execution.
- Approval requests expire after 24 hours by default. The dispatch cron marks expired requests and resumes the workflow without executing the action.
- The original durable workflow remains alive while waiting and resumes the same run after approval, rejection or expiry. It does not create a second workflow or a second run.
- Rejection, expiry, changed inputs or changed action versions never execute the proposed write.
- Approval requests and decisions are persisted and appear in run events and workspace activity history.

The approval card is a review surface, not an authority boundary. The server and database enforce every decision. The composer stop action remains available while a run waits for approval.

## Ambient work presentation

When OX is working, the chat may show small translucent/blurred activity cards in a secondary layer around the conversation. Examples include source discovery, source retrieval, evidence comparison, report composition and artifact creation.

Rules:
- Cards are projections of real run/tool/research events.
- Use stable operation identifiers and truthful states.
- Never invent source access, steps, percentages or completion.
- If detailed events are unavailable, show the known coarse run state.
- Cards may recede into a compact summary after completion; detailed history remains inspectable.
- They must not obscure messages, citations, composer controls or approval actions.
- Respect reduced motion, contrast, focus order and mobile performance.

## Interaction states

Define and test empty, composing, submitting, streaming/working, waiting for user input, waiting for approval, completed, failed, cancelled, reconnecting and retrying states. State transitions must be derived from persisted run state and ordered events, not independent UI booleans that can disagree.

## Visual quality bar

- Consistent composer height, padding, radius, control sizing and icon alignment.
- Clear typography hierarchy and comfortable readable body text.
- Restrained borders and surface elevation; no nested border stacks without purpose.
- Smooth but restrained transitions; no abrupt layout shifts.
- Responsive behavior from narrow mobile to large desktop.
- Keyboard, screen-reader, focus-visible and reduced-motion support.
- Visual regression review at representative viewport sizes and both themes.

## Non-goals

- Copying Claude's branding, exact layout or proprietary visual details.
- Replacing the landing page design.
- Exposing every backend subsystem in primary navigation.
- Simulating activity to make the interface appear busy.
