import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let database: "ok" | "unavailable" = "unavailable";

  try {
    await getDb().execute(sql`select 1`);
    database = "ok";
  } catch {
    // Keep connection details and provider errors out of the public health response.
  }

  const persistentStorage = database === "ok";
  const authenticatedWorkspaces =
    persistentStorage && Boolean(process.env.BETTER_AUTH_SECRET);

  return NextResponse.json(
    {
      name: "OX",
      status: persistentStorage ? "ok" : "degraded",
      mode: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown",
      checks: {
        database,
      },
      capabilities: {
        authenticatedWorkspaces,
        persistentStorage,
        liveResearchProviders: false,
        socialPublishing: false,
      },
    },
    { status: persistentStorage ? 200 : 503 },
  );
}
