# Social integrations

OX currently implements OAuth-backed **member account connections** and text-only publishing for X and LinkedIn. Facebook Pages, Instagram, LinkedIn organization pages, media uploads, analytics ingestion and provider-side consent revocation are not implemented.

## Required server environment

- `OAUTH_ENCRYPTION_KEY`: legacy single base64-encoded 32-byte key; retained for existing deployments.
- `OAUTH_ENCRYPTION_KEYS`: JSON object mapping key-version strings to base64-encoded 32-byte keys, used for staged key rotation.
- `OAUTH_ENCRYPTION_KEY_VERSION`: key-version string used for new encryption. When omitted, the legacy version `aes-256-gcm-v1` is used.
- `X_CLIENT_ID` and `X_CLIENT_SECRET`: confidential X OAuth 2.0 app credentials.
- `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET`: LinkedIn developer app credentials.
- `LINKEDIN_API_VERSION`: an API version in `YYYYMM` format that is currently enabled for the LinkedIn application.
- `CRON_SECRET`: bearer secret protecting the publishing worker.
- `OX_ENABLE_LIVE_PUBLISHING`: keep `0` until the release gates below pass. Set to `1` only after explicit operational approval.

All values are server-only. Never use a `NEXT_PUBLIC_` prefix.

## OAuth callback URLs

Register these exact callback URLs in each provider application:

- X: `https://YOUR_OX_HOST/api/integrations/x/callback`
- LinkedIn: `https://YOUR_OX_HOST/api/integrations/linkedin/callback`

The same host must be configured as `SOCIAL_OAUTH_BASE_URL`, `BETTER_AUTH_URL` or `APP_BASE_URL`. On Vercel Preview, OX uses the deployment's `VERCEL_URL` unless `SOCIAL_OAUTH_BASE_URL` is explicitly set. Preview and production provider applications should use separate callback registrations and credentials.

OX requests these scopes:

- X: `tweet.read`, `tweet.write`, `users.read`, `offline.access`. X uses authorization-code PKCE and confidential-client authentication. LinkedIn's standard web flow does not send PKCE parameters; its separately documented PKCE flow is for native clients and requires enablement.
- LinkedIn: `openid`, `profile`, `w_member_social`. The standard server-side three-legged OAuth flow is used; LinkedIn's documented PKCE flow is specifically for native clients and requires separate enablement.

Provider access to a scope depends on the products and permissions enabled for the developer application. OX marks an account publish-capable only when the returned scope set includes the relevant write permission.

## Credential security

OAuth state is random, stored as a SHA-256 hash, bound to the initiating workspace/user/provider, expires after ten minutes and is consumed once. PKCE verifiers are encrypted at rest. Access and refresh tokens are encrypted using AES-256-GCM with a per-record authenticated context containing workspace, provider and internal account ID. Tokens are never returned by account APIs.

For key rotation, configure `OAUTH_ENCRYPTION_KEYS` with both the current and replacement keys, set `OAUTH_ENCRYPTION_KEY_VERSION` to the replacement version, then call `POST /api/integrations/credentials/rotate` as a workspace owner/admin until the response reports `hasMore: false`. Each call rotates at most 50 provider credentials and 50 unconsumed OAuth states in one transaction. Records with a refresh lease still attached are deferred and keep `hasMore` true, including expired leases that have not yet been cleared. Keep every old key in the keyring until rotation is complete; only then may old key material be removed. The OAuth callback locks, decrypts and consumes its state in one transaction so it cannot race a state-key rotation.

When a social account is disconnected, OX immediately disables local capabilities, cancels queued publishing jobs and records the provider-revocation state. For X, OX uses the confidential-client OAuth 2.0 revoke endpoint to revoke both stored refresh and access tokens; the encrypted token payload is replaced with a tombstone only after provider confirmation. Failed remote revocations retain the encrypted payload for an owner/admin retry through `POST /api/integrations/accounts/{accountId}/revoke`. The current LinkedIn adapter does not claim remote token revocation support: it marks the credential `unsupported`, removes the locally stored token payload when key encryption is available, and instructs the owner to remove OX from LinkedIn's authorized-app settings.

Disconnect revokes OX's local credential record and cancels queued jobs. It does not guarantee provider-side token revocation; the user should also remove OX from the provider's connected-app settings.

## Publishing behavior and delivery guarantees

- The worker rechecks account state, publish capability, approved revision and immutable approval record immediately before the provider write.
- Jobs are claimed with row locks, a lease token and bounded attempts.
- Explicit HTTP 429 responses may be retried with bounded exponential backoff.
- Network failures and provider 5xx responses are ambiguous. They are quarantined as `uncertain`; OX does not blindly replay a potentially accepted post.
- Workspace owners/admins can reconcile uncertain jobs from the Delivery screen: confirm a provider post with its canonical ID/URL, or explicitly confirm no post exists before requeueing. Every decision requires a note and creates an audit event.
- If the provider confirms a post but local persistence fails, the job is also quarantined. This is at-least-once orchestration with duplicate-avoidance safeguards, not exactly-once delivery.
- Only text posts are supported. X uses `POST /2/tweets`. LinkedIn uses the versioned `POST /rest/posts` member-post API.
- The Vercel Hobby cron minimum interval is once per day and its invocation precision is per-hour (up to ±59 minutes). It is not suitable for time-sensitive scheduled delivery. Configure a higher-frequency scheduler before making exact-time publishing promises.

## Release gates

Keep `OX_ENABLE_LIVE_PUBLISHING=0` until all of the following are complete:

1. OAuth callbacks and token refresh have been tested against dedicated X and LinkedIn test applications.
2. Tenant-isolation, authorization and credential-refresh concurrency tests pass against PostgreSQL.
3. Live text-post tests pass with dedicated test accounts and explicit human approval.
4. Uncertain outcomes can be reconciled by an operator without retrying blindly.
5. A higher-frequency worker scheduler and monitoring/alerting are configured.
6. Provider terms, app access levels, scopes, data retention and revocation behavior have been reviewed.
