# OX infrastructure setup

This guide provisions the external database required by the authenticated web workspace.

## Selected stack

- Better Auth: email/password identity and server-side sessions.
- Neon: managed PostgreSQL.
- Drizzle ORM: typed queries and schema.
- Versioned SQL migration runner: applies packages/data/migrations in filename order and records checksums in ox_schema_migrations.
- Vercel: web hosting and environment configuration.

Better Auth owns user identity. OX owns workspace membership, roles and tenant authorization. Do not replace this boundary with client-side Supabase access or trust workspace IDs supplied by the browser.

## 1. Connect Neon through Vercel

1. Open the [Neon integration in the Vercel Marketplace](https://vercel.com/integrations/neon).
2. Install it for the OX Vercel project.
3. Choose **Create New Neon Account** if you do not already have Neon, or **Link Existing Neon Account** if you do.
4. Choose a region close to the primary users or Vercel deployment region.
5. Select the Free plan initially.
6. Enable Preview Branching so preview deployments receive isolated database branches.
7. Leave the optional Neon Managed Auth feature disabled. OX uses the Better Auth package and schema already defined in this repository.
8. Confirm that the integration connects to the OX project and injects DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED (direct) into the relevant environments.

Use the pooled DATABASE_URL for application traffic. The migration runner prefers DATABASE_URL_UNPOOLED for DDL and migration operations, falling back to DATABASE_URL when the direct URL is unavailable.

Neon provides a free plan and Vercel integration; plan limits and available features can change. See the [Neon integration details](https://vercel.com/marketplace/neon).

## 2. Configure Vercel environment variables

The Neon integration should inject DATABASE_URL and DATABASE_URL_UNPOOLED. Verify the targets in Vercel → OX → Settings → Environment Variables:

- Preview: isolated Neon preview branches.
- Production: the production Neon branch.
- Development: a development branch or local PostgreSQL.

BETTER_AUTH_SECRET has already been provisioned in Vercel with a separate encrypted value for Preview, Production and Development. Do not overwrite it with a shared public value.

BETTER_AUTH_URL is configured for the production origin. Preview deployments infer their host from the request.

## 3. Configure local development

Create apps/web/.env.local using apps/web/.env.example as a template.

Set DATABASE_URL to the Neon development branch connection string. Generate a separate local BETTER_AUTH_SECRET with:

```bash
openssl rand -base64 48
```

Use:
- BETTER_AUTH_URL=http://localhost:3000
- DATABASE_URL=<your development branch connection string>
- BETTER_AUTH_SECRET=<your local random secret>

Do not commit .env.local.

## 4. Install and migrate

From the repository root:

```bash
pnpm install
pnpm db:migrate
pnpm dev
```

Schema changes can be inspected with `pnpm db:generate`. Review the generated SQL, then promote the reviewed statements into the next numbered top-level SQL file in packages/data/migrations before running pnpm db:migrate. The production migration runner intentionally applies only numbered top-level SQL files; it does not automatically apply generated Drizzle Kit output.

The migration runner:
- Applies numbered SQL files in packages/data/migrations.
- Runs each migration inside a transaction.
- Uses a transaction-scoped advisory lock to serialize concurrent runners.
- Stores SHA-256 checksums in ox_schema_migrations.
- Refuses to continue if an already-applied migration file was modified.

Do not edit a migration after it has been applied to a shared database. Add a new numbered migration.

## 5. Verify authentication and tenancy

After the database migrations are applied:

1. Open /sign-up and create a test account.
2. Confirm the account is persisted in the Better Auth user table.
3. Confirm the first authenticated visit creates exactly one personal workspace and an owner membership.
4. Sign out and sign back in.
5. Add a source and verify it remains after reload.
6. Create a content draft and verify it remains after reload.
7. Approve the draft and confirm that the draft revision, approval record and activity event are written.
8. Attempt cross-origin mutations and confirm they are rejected.
9. Verify an unauthenticated request to /api/sources and /api/drafts returns 401.

## Current limitations

- Email verification is not enabled until a transactional email provider is configured.
- No OAuth/social account integrations are active.
- Research source records persist, but provider ingestion and research execution are not implemented.
- Draft creation and approval persist; content generation and publishing are not implemented.
- Agent conversations and messages persist. The Agent UI restores conversation history across reloads.
- The preview executes queued runs with a deterministic local demo provider; it requires no model API key and does not use an external LLM, web search or source ingestion. Responses are templates, not verified research.
- Demo execution is inline after queue creation. A separate background worker, retry/cancellation controls and live model provider remain outstanding.
- Preview and Production must use separate Neon branches.
