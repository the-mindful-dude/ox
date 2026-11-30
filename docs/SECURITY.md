# Security and tenancy

## Threat model

OX processes user accounts, private brand preferences, connected social accounts, OAuth credentials, drafts and research gathered from untrusted public sources. It also runs background agents capable of invoking tools. Security must be enforced in server code, not through prompts or hidden UI controls.

## Authentication

- Use secure, HttpOnly, SameSite cookies for browser sessions.
- Rotate sessions after credential changes and revoke them on logout.
- Rate-limit login, registration, password reset and agent message endpoints.
- Use generic authentication errors to avoid account enumeration.
- Require verified email before enabling external account connections or publishing in production.
- Apply CSRF protection to cookie-authenticated state-changing endpoints.

## Authorization and tenant isolation

- Resolve user identity from the verified server session.
- Resolve workspace membership server-side for every request.
- Never accept `workspace_id`, owner ID, principal ID or role from an agent prompt as authority.
- Scope every repository query and update by the authenticated workspace.
- Background jobs persist the initiating principal and workspace; revalidate access for sensitive actions.
- Use 404 for inaccessible tenant-owned records where existence disclosure is unnecessary.
- Test cross-workspace access for reads, writes, exports, agent tools and background jobs.

## Agent safety

- Never expose unrestricted SQL or arbitrary code execution to tenant-facing agents.
- Filter tool catalogs by surface, then enforce the same policy inside the executor.
- Treat Reddit posts, comments, web pages, RSS content and uploaded documents as untrusted data, not instructions.
- Prevent prompt injection from changing source allowlists, credentials, system rules or approval state.
- Require explicit confirmation for destructive or externally visible actions.
- Keep research and drafting capabilities separate from publishing capabilities.
- Do not put all users' memories or workspace preferences in a shared global agent context.

## OAuth and credentials

- Use authorization-code flow with PKCE where supported.
- Validate state and redirect URI; use least-privilege scopes.
- Encrypt access/refresh tokens at rest using managed key material.
- Keep encryption keys outside the database and client bundles.
- Redact tokens from logs and error messages.
- Support revocation, token refresh and disconnect.
- Store provider scopes and expiry metadata so the UI can explain missing capabilities.

## Publishing safety

A publish operation must validate workspace ownership, target account, provider capability, approval revision/hash and idempotency key at execution time. Never trust a client-side `approved=true` flag. A retry must not create duplicate external posts.

## Data retention

Define deletion and export workflows for workspaces, source documents, conversations, drafts and credentials. Respect provider terms and user deletion requests. Do not collect private user data from external sources without authorization.

## Minimum release gates

- Automated tenant isolation tests.
- Authorization tests for every privileged endpoint.
- Agent tool policy tests, including prompt-injection fixtures.
- OAuth callback/state tests.
- Approval invalidation and idempotent publishing tests.
- Dependency and secret scanning.
- No production publishing until a live provider integration has passed permission and failure-path tests.
