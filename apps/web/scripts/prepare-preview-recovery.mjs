import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const enabled = process.env.OX_RUN_PREVIEW_RECOVERY_CHECKS === "1";
if (!enabled) process.exit(0);

if (
  process.env.VERCEL_ENV !== "preview" ||
  process.env.VERCEL_GIT_COMMIT_REF !== "feat/durable-agent-checkpoints"
) {
  throw new Error(
    "Preview recovery checks are restricted to the feat/durable-agent-checkpoints Vercel preview deployment.",
  );
}

if (!process.env.DATABASE_URL_UNPOOLED && !process.env.DATABASE_URL) {
  throw new Error("A Neon preview DATABASE_URL is required for recovery verification.");
}

// Use the direct Neon connection for migrations and concurrent integration tests;
// the pooled connection is not appropriate for this one-off schema/test workload.
if (process.env.DATABASE_URL_UNPOOLED) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function run(args) {
  const result = spawnSync("pnpm", args, {
    cwd: repositoryRoot,
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Preview recovery command failed: pnpm ${args.join(" ")}`);
  }
}

console.log("[ox] Applying migrations to the isolated Neon preview branch.");
run(["db:migrate"]);

console.log("[ox] Running PostgreSQL agent recovery and concurrency tests.");
run([
  "--filter",
  "@ox/web",
  "exec",
  "vitest",
  "run",
  "lib/agent/agent-runtime-postgres.integration.test.ts",
]);

console.log("[ox] Preview database migration and recovery verification passed.");
