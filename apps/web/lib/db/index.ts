import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema";

let database: ReturnType<typeof drizzle<typeof schema>> | undefined;

export function getDb() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured. Connect a Neon PostgreSQL database before using persistent OX features.");
  }

  if (!database) {
    const sql = neon(connectionString);
    database = drizzle(sql, { schema });
  }

  return database;
}
