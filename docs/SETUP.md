# OX infrastructure setup

This guide provisions the external database required by the authenticated web workspace.

## Selected stack

- Better Auth: email/password identity and server-side sessions.
- Neon: managed PostgreSQL.
- Drizzle ORM: typed queries and schema.
- Versioned SQL migration runner: applies packages/data/migrations in filename order and records checksums in ox_schema_migrations.
- Vercel: web hosting and environment configuration.

Better Auth owns user identity. OX owns workspace membership, roles and tenant authorization. Do not replace this boundary with client-side Supabase access or trust workspace IDs supplied by the browser.

## 1. Create Neon databases

1. Open https://console.neon.tech/ and create a Neon project.
2. Use a region close to the primary application users or your Vercel deployment region.
3. Create separate branches for Preview and Production. Do not let preview deployments write to the production database.
4. In the Neon Connect dialog, select the branch and database, then copy the pooled connection string. It includes a hostname with -pooler.
5. Keep the connection string private.

## 2. Configure Vercel environment variables

Open the OX project in Vercel → Settings → Environment Variables.

Set DATABASE_URL:
- Preview: pooled connection string for the Neon Preview branch.
- Production: pooled connection string for the Neon Production branch.
- Development: local Neon development branch or local PostgreSQL.

BETTER_AUTH_SECRET has already been provisioned in Vercel with a separate encrypted value for Preview, Production and Development. Do not overwrite it with a shared public value.

BETTER_AUTH_URL is configured for the production origin. Leave it unset for Preview so Better Auth can infer the deployment host.

After changing environment variables, redeploy the relevant environment.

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

Schema changes can be inspected with `pnpm db:generate`. Review the generated SQL, then promote the reviewed statements into the next numbered top-level SQL file in packages/data/migrations before running pnpm db:migrate. The production migration runner intentionally applies only numbered top-level SQL files; it does not automatically apply generated Drizzle Kit output.\n\nThe migration runner:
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
- Preview and Production must use separate Neon branches.
