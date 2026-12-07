-- Durable occurrences for recurring, timezone-aware maintenance windows.
CREATE TABLE workspace_monitor_maintenance_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 100),
  recurrence text NOT NULL CHECK (recurrence IN ('daily','weekly')),
  days_of_week integer[] NOT NULL DEFAULT ARRAY[]::integer[],
  local_start_time text NOT NULL CHECK (local_start_time ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 5 AND 10080),
  starts_on date NOT NULL,
  ends_on date,
  suppress_notifications boolean NOT NULL DEFAULT true,
  suppress_escalations boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK (array_position(days_of_week, NULL) IS NULL),
  CHECK (cardinality(days_of_week) <= 7),
  CHECK (days_of_week <@ ARRAY[0,1,2,3,4,5,6]::integer[]),
  CHECK (recurrence <> 'weekly' OR cardinality(days_of_week) > 0)
);
CREATE INDEX workspace_monitor_maintenance_schedules_active_idx
  ON workspace_monitor_maintenance_schedules(workspace_id, enabled, created_at);

CREATE TABLE workspace_monitor_maintenance_occurrences (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  schedule_id uuid NOT NULL,
  occurrence_key text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, schedule_id, occurrence_key),
  FOREIGN KEY (workspace_id, schedule_id)
    REFERENCES workspace_monitor_maintenance_schedules(workspace_id, id) ON DELETE CASCADE,
  CHECK (ends_at > starts_at)
);
CREATE INDEX workspace_monitor_maintenance_occurrences_active_idx
  ON workspace_monitor_maintenance_occurrences(workspace_id, starts_at, ends_at);
