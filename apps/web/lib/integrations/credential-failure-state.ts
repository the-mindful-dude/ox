import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";

type Database = NodePgDatabase<typeof schema>;

export async function updateSocialAccountStateForCredentialFailure(input: {
  workspaceId: number;
  accountId: number;
  credentialId: number | null;
  credentialUpdatedAt: string | null;
  status: "expired" | "reauthorization_required";
  db?: Database;
}): Promise<boolean> {
  if (input.credentialId === null || input.credentialUpdatedAt === null) return false;

  const [updated] = await (input.db ?? getDb()).update(socialAccounts).set({
    status: input.status,
    capabilities: { read: false, publish: false },
    updatedAt: new Date(),
  }).where(and(
    eq(socialAccounts.id, input.accountId),
    eq(socialAccounts.workspaceId, input.workspaceId),
    sql`EXISTS (
      SELECT 1 FROM integration_credentials
      WHERE id=${input.credentialId}
        AND workspace_id=${input.workspaceId}
        AND social_account_id=${input.accountId}
        AND revoked_at IS NULL
        AND updated_at=${input.credentialUpdatedAt}::timestamptz
    )`,
  )).returning({ id: socialAccounts.id });

  return Boolean(updated);
}
