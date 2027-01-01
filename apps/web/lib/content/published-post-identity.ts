import { sql, type SQL } from "drizzle-orm";

type QueryResult = { rows: unknown[] };
type QueryExecutor = (query: SQL) => Promise<QueryResult>;

export async function assertPublishedPostIdentity(
  execute: QueryExecutor,
  input: {
    workspaceId: number;
    draftId: number;
    socialAccountId: number;
    providerPostId: string;
  },
): Promise<void> {
  const result = await execute(sql`
    SELECT workspace_id, draft_id
    FROM published_posts
    WHERE social_account_id = ${input.socialAccountId}
      AND provider_post_id = ${input.providerPostId}
    FOR UPDATE
  `);
  const existing = result.rows[0] as
    | { workspace_id: number | string; draft_id: number | string }
    | undefined;

  if (!existing
    || Number(existing.workspace_id) !== input.workspaceId
    || Number(existing.draft_id) !== input.draftId) {
    throw new Error("published_post_identity_conflict");
  }
}
