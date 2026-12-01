-- Keep the content review record immutable after it has been written.
-- Workspace cascades may still remove records for account/workspace deletion or retention.
CREATE OR REPLACE FUNCTION prevent_content_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'content audit records are immutable' USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS content_revisions_immutable_update ON content_revisions;
CREATE TRIGGER content_revisions_immutable_update
  BEFORE UPDATE ON content_revisions
  FOR EACH ROW EXECUTE FUNCTION prevent_content_audit_mutation();

DROP TRIGGER IF EXISTS content_approvals_immutable_update ON content_approvals;
CREATE TRIGGER content_approvals_immutable_update
  BEFORE UPDATE ON content_approvals
  FOR EACH ROW EXECUTE FUNCTION prevent_content_audit_mutation();

CREATE INDEX IF NOT EXISTS content_drafts_scheduled_workspace_idx
  ON content_drafts(workspace_id, scheduled_at)
  WHERE status = 'scheduled' AND scheduled_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS content_approvals_current_revision_idx
  ON content_approvals(workspace_id, draft_id, revision, decision);
