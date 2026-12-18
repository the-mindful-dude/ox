-- Enforce tenant identity across resource-to-resource relationships.
-- Required historical links are never rewritten or deleted: if legacy data is
-- inconsistent, abort with a clear error and require an explicit repair plan.
CREATE UNIQUE INDEX IF NOT EXISTS research_sources_workspace_id_unique
  ON research_sources (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS research_runs_workspace_id_unique
  ON research_runs (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS research_briefs_workspace_id_unique
  ON research_briefs (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS brand_profiles_workspace_id_unique
  ON brand_profiles (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS social_accounts_workspace_id_unique
  ON social_accounts (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_agent_conversations_workspace_id_unique
  ON workspace_agent_conversations (workspace_id, id);

-- Replace the legacy single-column cascading FK: a linked credential should be
-- detached when its account is removed, not cascade-delete the credential row.
ALTER TABLE integration_credentials
  DROP CONSTRAINT IF EXISTS integration_credentials_social_account_id_fkey;
CREATE UNIQUE INDEX IF NOT EXISTS content_drafts_workspace_id_unique
  ON content_drafts (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS content_approvals_workspace_id_unique
  ON content_approvals (workspace_id, id);

-- Nullable associations are detached when their target belongs to another
-- workspace. Draft content remains intact and can be re-linked by its owner.
UPDATE content_drafts AS draft SET brand_profile_id = NULL
WHERE brand_profile_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM brand_profiles AS profile
  WHERE profile.workspace_id = draft.workspace_id AND profile.id = draft.brand_profile_id
);
UPDATE content_drafts AS draft SET target_account_id = NULL
WHERE target_account_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM social_accounts AS account
  WHERE account.workspace_id = draft.workspace_id AND account.id = draft.target_account_id
);
UPDATE content_drafts AS draft SET research_run_id = NULL
WHERE research_run_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM research_runs AS run
  WHERE run.workspace_id = draft.workspace_id AND run.id = draft.research_run_id
);

-- A linked credential must never point to another tenant's social account.
UPDATE integration_credentials AS credential SET social_account_id = NULL
WHERE social_account_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM social_accounts AS account
  WHERE account.workspace_id = credential.workspace_id AND account.id = credential.social_account_id
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM research_runs child LEFT JOIN research_sources parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.source_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: research_runs contains cross-workspace or missing research_sources';
  END IF;
  IF EXISTS (SELECT 1 FROM research_brief_analyses child LEFT JOIN research_briefs parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.brief_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: research_brief_analyses contains cross-workspace or missing research_briefs';
  END IF;
  IF EXISTS (SELECT 1 FROM research_brief_rankings child LEFT JOIN research_briefs parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.brief_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: research_brief_rankings contains cross-workspace or missing research_briefs';
  END IF;
  IF EXISTS (SELECT 1 FROM content_revisions child LEFT JOIN content_drafts parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.draft_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: content_revisions contains cross-workspace or missing content_drafts';
  END IF;
  IF EXISTS (SELECT 1 FROM content_approvals child LEFT JOIN content_drafts parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.draft_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: content_approvals contains cross-workspace or missing content_drafts';
  END IF;
  IF EXISTS (SELECT 1 FROM publishing_jobs child
    LEFT JOIN content_drafts draft ON draft.workspace_id = child.workspace_id AND draft.id = child.draft_id
    LEFT JOIN content_approvals approval ON approval.workspace_id = child.workspace_id AND approval.id = child.approval_id
    LEFT JOIN social_accounts account ON account.workspace_id = child.workspace_id AND account.id = child.target_account_id
    WHERE draft.id IS NULL OR approval.id IS NULL OR account.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: publishing_jobs contains cross-workspace or missing draft, approval, or target account';
  END IF;
  IF EXISTS (SELECT 1 FROM published_posts child
    LEFT JOIN content_drafts draft ON draft.workspace_id = child.workspace_id AND draft.id = child.draft_id
    LEFT JOIN social_accounts account ON account.workspace_id = child.workspace_id AND account.id = child.social_account_id
    WHERE draft.id IS NULL OR account.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: published_posts contains cross-workspace or missing draft or social account';
  END IF;
  IF EXISTS (SELECT 1 FROM workspace_agent_runs child LEFT JOIN workspace_agent_conversations parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.conversation_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: workspace_agent_runs contains cross-workspace or missing conversations';
  END IF;
  IF EXISTS (SELECT 1 FROM workspace_automation_versions child LEFT JOIN workspace_automations parent
    ON parent.workspace_id = child.workspace_id AND parent.id = child.automation_id WHERE parent.id IS NULL) THEN
    RAISE EXCEPTION '0069 blocked: workspace_automation_versions contains cross-workspace or missing automations';
  END IF;
END;
$$;

ALTER TABLE research_runs
  ADD CONSTRAINT research_runs_source_workspace_fk
  FOREIGN KEY (workspace_id, source_id) REFERENCES research_sources (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE research_brief_analyses
  ADD CONSTRAINT research_brief_analyses_brief_workspace_fk
  FOREIGN KEY (workspace_id, brief_id) REFERENCES research_briefs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE research_brief_rankings
  ADD CONSTRAINT research_brief_rankings_brief_workspace_fk
  FOREIGN KEY (workspace_id, brief_id) REFERENCES research_briefs (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE content_drafts
  ADD CONSTRAINT content_drafts_brand_profile_workspace_fk
  FOREIGN KEY (workspace_id, brand_profile_id) REFERENCES brand_profiles (workspace_id, id) ON DELETE SET NULL (brand_profile_id),
  ADD CONSTRAINT content_drafts_target_account_workspace_fk
  FOREIGN KEY (workspace_id, target_account_id) REFERENCES social_accounts (workspace_id, id) ON DELETE SET NULL (target_account_id),
  ADD CONSTRAINT content_drafts_research_run_workspace_fk
  FOREIGN KEY (workspace_id, research_run_id) REFERENCES research_runs (workspace_id, id) ON DELETE SET NULL (research_run_id);
ALTER TABLE content_revisions
  ADD CONSTRAINT content_revisions_draft_workspace_fk
  FOREIGN KEY (workspace_id, draft_id) REFERENCES content_drafts (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE content_approvals
  ADD CONSTRAINT content_approvals_draft_workspace_fk
  FOREIGN KEY (workspace_id, draft_id) REFERENCES content_drafts (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE publishing_jobs
  ADD CONSTRAINT publishing_jobs_draft_workspace_fk
  FOREIGN KEY (workspace_id, draft_id) REFERENCES content_drafts (workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT publishing_jobs_approval_workspace_fk
  FOREIGN KEY (workspace_id, approval_id) REFERENCES content_approvals (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT publishing_jobs_account_workspace_fk
  FOREIGN KEY (workspace_id, target_account_id) REFERENCES social_accounts (workspace_id, id) ON DELETE RESTRICT;
ALTER TABLE published_posts
  ADD CONSTRAINT published_posts_draft_workspace_fk
  FOREIGN KEY (workspace_id, draft_id) REFERENCES content_drafts (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT published_posts_account_workspace_fk
  FOREIGN KEY (workspace_id, social_account_id) REFERENCES social_accounts (workspace_id, id) ON DELETE RESTRICT;
ALTER TABLE workspace_agent_runs
  ADD CONSTRAINT workspace_agent_runs_conversation_workspace_fk
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES workspace_agent_conversations (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE workspace_automation_versions
  ADD CONSTRAINT workspace_automation_versions_automation_workspace_fk
  FOREIGN KEY (workspace_id, automation_id) REFERENCES workspace_automations (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE integration_credentials
  ADD CONSTRAINT integration_credentials_social_account_workspace_fk
  FOREIGN KEY (workspace_id, social_account_id) REFERENCES social_accounts (workspace_id, id) ON DELETE SET NULL (social_account_id);

CREATE INDEX content_revisions_workspace_draft_fk_idx ON content_revisions (workspace_id, draft_id);
CREATE INDEX content_approvals_workspace_draft_fk_idx ON content_approvals (workspace_id, draft_id);
CREATE INDEX publishing_jobs_workspace_draft_fk_idx ON publishing_jobs (workspace_id, draft_id);
CREATE INDEX publishing_jobs_workspace_approval_fk_idx ON publishing_jobs (workspace_id, approval_id);
CREATE INDEX published_posts_workspace_draft_fk_idx ON published_posts (workspace_id, draft_id);
CREATE INDEX workspace_agent_runs_conversation_fk_idx ON workspace_agent_runs (workspace_id, conversation_id);
CREATE INDEX workspace_automation_versions_automation_fk_idx ON workspace_automation_versions (workspace_id, automation_id);
CREATE INDEX integration_credentials_social_account_fk_idx ON integration_credentials (workspace_id, social_account_id) WHERE social_account_id IS NOT NULL;
