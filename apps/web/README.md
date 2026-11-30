# OX Web Application

A Next.js App Router application for the OX social operations workspace.

## Run locally

Requirements: Node.js 20.11+ and pnpm 9.15.9.

```bash
pnpm install
pnpm --filter @ox/web dev
```

Open http://localhost:3000.

## Current release boundary

This is an interactive preview application. It includes responsive workspace navigation, theme switching, a draft review queue, local source configuration, and illustrative agent conversation states. Preview state is held in React memory and is reset when the page reloads.

The following are intentionally not represented as live capabilities yet: authentication, tenant isolation, persistent workspace data, model inference, external research ingestion, social OAuth, publishing, recurring background jobs and analytics. The health endpoint exposes these capability flags.

## Architecture

The application is a presentation client. Business rules belong in the shared packages and authenticated server-side application layer. Provider credentials and publishing operations must never be implemented in browser code.
