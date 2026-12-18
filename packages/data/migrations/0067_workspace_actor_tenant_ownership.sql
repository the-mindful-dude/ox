-- Preserve immutable snapshots while allowing only their live actor pointer to be cleared.
CREATE OR REPLACE FUNCTION prevent_automation_run_update() RETURNS trigger AS $$
BEGIN
  IF OLD.requested_by IS NOT NULL
     AND NEW.requested_by IS NULL
     AND (to_jsonb(NEW) - 'requested_by') = (to_jsonb(OLD) - 'requested_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'automation execution snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_automation_version_update() RETURNS trigger AS $$
BEGIN
  IF OLD.created_by IS NOT NULL
     AND NEW.created_by IS NULL
     AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'automation version snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

-- Enforce workspace membership for human attribution across research, content,
-- agent runtime and automation records. Repair legacy references without deleting history.
UPDATE research_sources AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE content_drafts AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE content_revisions AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE activity_events AS target SET actor_user_id=NULL WHERE actor_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.actor_user_id);
UPDATE workspace_agent_conversations AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE workspace_agent_runs AS target SET requested_by=NULL WHERE requested_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.requested_by);
UPDATE workspace_agent_budgets AS target SET updated_by=NULL WHERE updated_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.updated_by);
UPDATE workspace_agent_preferences AS target SET updated_by=NULL WHERE updated_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.updated_by);
UPDATE research_runs AS target SET requested_by=NULL WHERE requested_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.requested_by);
UPDATE research_briefs AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE research_briefs AS target SET updated_by=NULL WHERE updated_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.updated_by);
UPDATE research_brief_analyses AS target SET requested_by=NULL WHERE requested_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.requested_by);
UPDATE research_brief_rankings AS target SET requested_by=NULL WHERE requested_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.requested_by);
UPDATE workspace_automations AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE workspace_automation_versions AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE workspace_monitor_slos AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE workspace_monitor_services AS target SET owner_user_id=NULL WHERE owner_user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.owner_user_id);
UPDATE workspace_monitor_services AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);
UPDATE workspace_automation_runs AS target SET requested_by=NULL WHERE requested_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.requested_by);
UPDATE automation_webhook_endpoints AS target SET created_by=NULL WHERE created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspace_id=target.workspace_id AND member.user_id=target.created_by);

ALTER TABLE research_sources ADD CONSTRAINT research_sources_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE content_drafts ADD CONSTRAINT content_drafts_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE content_revisions ADD CONSTRAINT content_revisions_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE activity_events ADD CONSTRAINT activity_events_actor_user_id_member_fk FOREIGN KEY (workspace_id,actor_user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (actor_user_id);
ALTER TABLE workspace_agent_conversations ADD CONSTRAINT workspace_agent_conversations_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_agent_runs ADD CONSTRAINT workspace_agent_runs_requested_by_member_fk FOREIGN KEY (workspace_id,requested_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (requested_by);
ALTER TABLE workspace_agent_budgets ADD CONSTRAINT workspace_agent_budgets_updated_by_member_fk FOREIGN KEY (workspace_id,updated_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (updated_by);
ALTER TABLE workspace_agent_preferences ADD CONSTRAINT workspace_agent_preferences_updated_by_member_fk FOREIGN KEY (workspace_id,updated_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (updated_by);
ALTER TABLE research_runs ADD CONSTRAINT research_runs_requested_by_member_fk FOREIGN KEY (workspace_id,requested_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (requested_by);
ALTER TABLE research_briefs ADD CONSTRAINT research_briefs_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE research_briefs ADD CONSTRAINT research_briefs_updated_by_member_fk FOREIGN KEY (workspace_id,updated_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (updated_by);
ALTER TABLE research_brief_analyses ADD CONSTRAINT research_brief_analyses_requested_by_member_fk FOREIGN KEY (workspace_id,requested_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (requested_by);
ALTER TABLE research_brief_rankings ADD CONSTRAINT research_brief_rankings_requested_by_member_fk FOREIGN KEY (workspace_id,requested_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (requested_by);
ALTER TABLE workspace_automations ADD CONSTRAINT workspace_automations_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_automation_versions ADD CONSTRAINT workspace_automation_versions_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_slos ADD CONSTRAINT workspace_monitor_slos_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_monitor_services ADD CONSTRAINT workspace_monitor_services_owner_user_id_member_fk FOREIGN KEY (workspace_id,owner_user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (owner_user_id);
ALTER TABLE workspace_monitor_services ADD CONSTRAINT workspace_monitor_services_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);
ALTER TABLE workspace_automation_runs ADD CONSTRAINT workspace_automation_runs_requested_by_member_fk FOREIGN KEY (workspace_id,requested_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (requested_by);
ALTER TABLE automation_webhook_endpoints ADD CONSTRAINT automation_webhook_endpoints_created_by_member_fk FOREIGN KEY (workspace_id,created_by) REFERENCES workspace_members(workspace_id,user_id) ON DELETE SET NULL (created_by);

CREATE INDEX research_sources_created_by_member_idx ON research_sources(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX content_drafts_created_by_member_idx ON content_drafts(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX content_revisions_created_by_member_idx ON content_revisions(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX activity_events_actor_user_id_member_idx ON activity_events(workspace_id,actor_user_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX workspace_agent_conversations_created_by_member_idx ON workspace_agent_conversations(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_agent_runs_requested_by_member_idx ON workspace_agent_runs(workspace_id,requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX workspace_agent_budgets_updated_by_member_idx ON workspace_agent_budgets(workspace_id,updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX workspace_agent_preferences_updated_by_member_idx ON workspace_agent_preferences(workspace_id,updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX research_runs_requested_by_member_idx ON research_runs(workspace_id,requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX research_briefs_created_by_member_idx ON research_briefs(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX research_briefs_updated_by_member_idx ON research_briefs(workspace_id,updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX research_brief_analyses_requested_by_member_idx ON research_brief_analyses(workspace_id,requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX research_brief_rankings_requested_by_member_idx ON research_brief_rankings(workspace_id,requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX workspace_automations_created_by_member_idx ON workspace_automations(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_automation_versions_created_by_member_idx ON workspace_automation_versions(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_slos_created_by_member_idx ON workspace_monitor_slos(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_monitor_services_owner_user_id_member_idx ON workspace_monitor_services(workspace_id,owner_user_id) WHERE owner_user_id IS NOT NULL;
CREATE INDEX workspace_monitor_services_created_by_member_idx ON workspace_monitor_services(workspace_id,created_by) WHERE created_by IS NOT NULL;
CREATE INDEX workspace_automation_runs_requested_by_member_idx ON workspace_automation_runs(workspace_id,requested_by) WHERE requested_by IS NOT NULL;
CREATE INDEX automation_webhook_endpoints_created_by_member_idx ON automation_webhook_endpoints(workspace_id,created_by) WHERE created_by IS NOT NULL;
