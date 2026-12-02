import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Pool } from "pg";
import { config } from "dotenv";

async function main() {
  config({ path: join(process.cwd(), "apps", "web", ".env.local") });
  config();
  const connectionString = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required to apply OX migrations.");

  const migrationDirectory = join(process.cwd(), "packages", "data", "migrations");
  const legacyChecksums = new Map([
    ["0006_research_ingestion.sql", "9ef43ca6875d0661443b406928b18f9a6e53f4d74b8baf3032cbe5f994ddde59"],
  ]);
  const migrationFiles = (await readdir(migrationDirectory))
    .filter((file) => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
    .sort();

  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS ox_schema_migrations (
        name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    for (const name of migrationFiles) {
      const path = join(migrationDirectory, name);
      const contents = await readFile(path, "utf8");
      const checksum = createHash("sha256").update(contents).digest("hex");

      await client.query("BEGIN");
      try {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('ox-schema-migrations'))");
        const existing = await client.query<{ checksum: string }>(
          "SELECT checksum FROM ox_schema_migrations WHERE name = $1",
          [name],
        );

        if (existing.rows[0]) {
          if (existing.rows[0].checksum !== checksum) {
            const knownLegacyChecksum = legacyChecksums.get(name);
            if (knownLegacyChecksum !== existing.rows[0].checksum) {
              throw new Error(`Applied migration ${name} has changed. Add a new migration instead of editing it.`);
            }

            // 0006 originally collided with the legacy research_runs table from
            // 0001. Accept only the exact historical checksum and only when the
            // source-scoped schema it created is already present.
            const compatible = await client.query<{ ready: boolean }>(`
              SELECT
                to_regclass('public.research_items') IS NOT NULL
                AND EXISTS (
                  SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public'
                    AND table_name = 'research_runs'
                    AND column_name = 'source_id'
                ) AS ready
            `);
            if (!compatible.rows[0]?.ready) {
              throw new Error(`Legacy migration ${name} checksum is known, but its expected schema is incomplete.`);
            }
            await client.query(
              "UPDATE ox_schema_migrations SET checksum = $2 WHERE name = $1",
              [name, checksum],
            );
          }
          await client.query("COMMIT");
          continue;
        }

        await client.query(contents);
        await client.query(
          "INSERT INTO ox_schema_migrations (name, checksum) VALUES ($1, $2)",
          [name, checksum],
        );
        await client.query("COMMIT");
        process.stdout.write(`Applied ${name}\n`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    process.stdout.write(`Migration check complete. ${migrationFiles.length} migration file(s) found.\n`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Migration failed: ${error instanceof Error ? error.message : "Unknown error"}\n`);
  process.exitCode = 1;
});
