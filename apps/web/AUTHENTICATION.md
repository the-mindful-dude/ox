# OX authentication

OX uses GitHub OAuth through Better Auth. Email/password registration and sign-in are disabled.

## GitHub OAuth App

Create an OAuth App in [GitHub Developer Settings](https://github.com/settings/developers).

- Application name: `OX`
- Homepage URL: the canonical OX production URL
- Scopes requested by OX: `read:user`, `user:email`
- For a GitHub App, grant **Account permissions → Email addresses → Read-only** and ensure the app installation/authorization includes that permission. For a classic OAuth App, grant the `user:email` scope.

Register the exact callback URLs used by each environment:

| Environment | Authorization callback URL |
| --- | --- |
| Production | `https://YOUR_PRODUCTION_DOMAIN/api/auth/callback/github` |
| Preview | `https://YOUR_STABLE_BRANCH_DOMAIN.vercel.app/api/auth/callback/github` |
| Local development | `http://localhost:3000/api/auth/callback/github` |

OX resolves the GitHub identity by requesting `/user` and `/user/emails` with the OAuth access token and requires GitHub to return a primary, verified email. It does not trust an arbitrary profile email. Better Auth account linking is restricted to matching emails, and different-email linking remains disabled. A compatibility setting permits a verified GitHub identity to recover legacy local user rows created before this verified-email resolver existed; this is acceptable only while GitHub remains the sole sign-in provider and email/password auth remains disabled. Re-evaluate that setting before adding another identity provider or credential-based sign-in. If the verified primary email is unavailable, sign-in fails closed rather than attaching the GitHub identity to an unrelated OX user.

For Preview, OX requires Vercel's stable `VERCEL_BRANCH_URL`. It deliberately does not fall back to `BETTER_AUTH_URL` or the per-deployment `VERCEL_URL`; a missing branch alias fails closed rather than sending an OAuth callback to another environment. Register the exact stable branch callback domain with the GitHub OAuth App. Do not use wildcard callback matching.

## Environment variables

Set these server-side Vercel project environment variables:

- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`
- `BETTER_AUTH_SECRET` (at least 32 characters; use a cryptographically random value)
- `DATABASE_URL`

Set `BETTER_AUTH_URL` to the canonical production origin. Preview uses `VERCEL_BRANCH_URL`; local development uses `http://localhost:3000`. Do not set a Preview deployment's `BETTER_AUTH_URL` to the production domain.

`BETTER_AUTH_TRUSTED_ORIGINS` is an optional comma-separated list of additional HTTPS origins. Each value must be an origin only (no path, query or fragment). Do not add per-deployment Vercel URLs: OX trusts the canonical application origin and explicitly configured additional origins only.

Apply the OAuth credentials and Better Auth secret to the relevant Vercel environments. For local development, put the same credentials in `apps/web/.env.local`. Keep `BETTER_AUTH_SECRET` separate from the GitHub client secret.

After adding or rotating OAuth credentials, redeploy the affected environment. The sign-in page intentionally disables the GitHub button when a required credential or database URL is missing.

## Security

- Never prefix GitHub credentials with `NEXT_PUBLIC_`.
- Never commit `.env.local` or OAuth client secrets.
- OX stores the Better Auth session and linked GitHub account in PostgreSQL.
- GitHub OAuth is used for identity. OX does not request repository access or repository scopes.
- OAuth initiation accepts only the HTTPS GitHub authorization endpoint. Provider error details are not reflected directly into the sign-in page.
- Better Auth uses database-backed rate limiting and secure cookies in production.

## Application route boundaries

- `/` is the public product landing page and does not require a session.
- `/sign-in` is the only interactive authentication entry point.
- `/workspace` is the authenticated application entry point. It resolves the current session and workspace server-side.
- GitHub OAuth returns to `/workspace`; an unauthenticated workspace request is redirected to `/sign-in`.
- `/sign-up` redirects to `/sign-in`. There is no email/password registration or password sign-in flow.

The GitHub provider is the sole configured identity provider. Keep `emailAndPassword.enabled` false and do not add password credentials as an alternative authentication path. The email address returned by GitHub is profile/session data, not a separate login method.
