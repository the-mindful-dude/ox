import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";

function createDatabase(connectionString: string) {
  const sql = neon(connectionString);
  return drizzle(sql, { schema });
}

let database: ReturnType<typeof createDatabase> | undefined;

export function getDb() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured. Connect a Neon PostgreSQL database before using persistent OX features.");
  }

  if (!database) database = createDatabase(connectionString);
  return database;
}
