# OX authentication

OX uses GitHub OAuth through Better Auth. Email/password registration and sign-in are disabled.

## GitHub OAuth App

Create an OAuth App in [GitHub Developer Settings](https://github.com/settings/developers).

- Application name: `OX`
- Homepage URL: `https://ox-ebon.vercel.app`
- Scopes requested by OX: `read:user`, `user:email`

Register these callback URLs on the OAuth App:

| Environment | Authorization callback URL |
| --- | --- |
| Production | `https://ox-ebon.vercel.app/api/auth/callback/github` |
| Preview branch | `https://ox-git-feat-durable-ag-f4ab0f-muhammad-ahmads-projects-1f75370b.vercel.app/api/auth/callback/github` |
| Local development | `http://localhost:3000/api/auth/callback/github` |

GitHub OAuth Apps support multiple callback URLs (up to 10). Keep the registered callback URLs exact; do not use wildcard callback matching.

## Environment variables

Set these server-side Vercel project environment variables:

- `GITHUB_CLIENT_ID`
- `GITHUB_CLIENT_SECRET`

Apply `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `BETTER_AUTH_SECRET` (at least 32 characters) and `DATABASE_URL` to the relevant Vercel environments. Apply the OAuth App credentials to Production and Preview. For local development, put the same credentials in `apps/web/.env.local`.

The Better Auth signing secret is managed separately per Vercel environment as `BETTER_AUTH_SECRET`. Do not reuse it as the GitHub client secret.

The canonical production origin is configured as `BETTER_AUTH_URL`. On Vercel Preview, OX uses `VERCEL_BRANCH_URL` as the canonical OAuth and session origin (not the per-deployment `VERCEL_URL`) so the callback, cookie host and final workspace URL stay aligned. The GitHub OAuth App callback must match the stable branch callback URL above. Local development uses `http://localhost:3000`.

After adding or rotating OAuth credentials, redeploy the affected environment. The sign-in page intentionally disables the GitHub button when either GitHub credential is missing.

## Security

- Never prefix GitHub credentials with `NEXT_PUBLIC_`.
- Never commit `.env.local` or OAuth client secrets.
- OX stores the Better Auth session and linked GitHub account in PostgreSQL.
- GitHub OAuth is used for identity. OX does not request repository access or repository scopes.

## Application route boundaries

- `/` is the public product landing page and does not require a session.
- `/sign-in` is the only interactive authentication entry point.
- `/workspace` is the authenticated application entry point. It resolves the current session and workspace server-side.
- GitHub OAuth returns to `/workspace`; an unauthenticated workspace request is redirected to `/sign-in`.
- `/sign-up` redirects to `/sign-in`. There is no email/password registration or password sign-in flow.

The GitHub provider is the sole configured identity provider. Keep `emailAndPassword.enabled` false and do not add password credentials as an alternative authentication path. The email address returned by GitHub is profile/session data, not a separate login method.
