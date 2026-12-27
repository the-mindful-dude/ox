-- Durable research monitor baselines, observation fingerprints and quiet periods.
CREATE TABLE workspace_automation_monitor_cursors (
  workspace_id bigint NOT NULL,
  automation_id uuid NOT NULL,
  source_id bigint NOT NULL,
  baseline_version integer,
  baseline_completed_at timestamptz,
  last_signal_at timestamptz,
  quiet_period_minutes integer NOT NULL DEFAULT 0
    CHECK (quiet_period_minutes BETWEEN 0 AND 10080),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, automation_id, source_id),
  CONSTRAINT workspace_automation_monitor_cursors_automation_fk
    FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations (workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT workspace_automation_monitor_cursors_source_fk
    FOREIGN KEY (workspace_id, source_id)
    REFERENCES research_sources (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE workspace_automation_monitor_observations (
  workspace_id bigint NOT NULL,
  automation_id uuid NOT NULL,
  source_id bigint NOT NULL,
  external_id text NOT NULL,
  content_hash text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, automation_id, source_id, external_id),
  CONSTRAINT workspace_automation_monitor_observations_cursor_fk
    FOREIGN KEY (workspace_id, automation_id, source_id)
    REFERENCES workspace_automation_monitor_cursors (workspace_id, automation_id, source_id)
    ON DELETE CASCADE
);

CREATE INDEX workspace_automation_monitor_observations_seen_idx
  ON workspace_automation_monitor_observations (last_seen_at);
