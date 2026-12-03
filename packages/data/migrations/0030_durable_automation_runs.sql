CREATE UNIQUE INDEX workspace_agent_runs_workspace_id_unique ON workspace_agent_runs (workspace_id, id);
CREATE UNIQUE INDEX workspace_automations_workspace_id_unique ON workspace_automations (workspace_id, id);
CREATE UNIQUE INDEX workspace_automation_signals_workspace_id_unique ON workspace_automation_signals (workspace_id, id);

CREATE TABLE workspace_automation_runs (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL REFERENCES workspace_automations(id) ON DELETE CASCADE,
  signal_id uuid REFERENCES workspace_automation_signals(id) ON DELETE SET NULL,
  agent_run_id bigint NOT NULL REFERENCES workspace_agent_runs(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  idempotency_key text NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  requested_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, automation_id, idempotency_key),
  UNIQUE (agent_run_id),
  CONSTRAINT workspace_automation_runs_automation_workspace_fk
    FOREIGN KEY (workspace_id, automation_id) REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_runs_agent_workspace_fk
    FOREIGN KEY (workspace_id, agent_run_id) REFERENCES workspace_agent_runs(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX workspace_automation_runs_recent_idx
  ON workspace_automation_runs (workspace_id, automation_id, created_at DESC);

CREATE INDEX workspace_automation_runs_workspace_recent_idx
  ON workspace_automation_runs (workspace_id, created_at DESC);

CREATE FUNCTION prevent_automation_run_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'automation execution snapshots are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER workspace_automation_runs_immutable
  BEFORE UPDATE ON workspace_automation_runs
  FOR EACH ROW EXECUTE FUNCTION prevent_automation_run_update();
