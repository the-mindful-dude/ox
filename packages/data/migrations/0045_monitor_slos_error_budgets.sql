-- Workspace-scoped HTTP monitor SLOs, materialized rolling error-budget state and transition history.
CREATE TABLE workspace_monitor_slos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  automation_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  sli_type text NOT NULL CHECK (sli_type IN ('availability','latency')),
  objective_basis_points integer NOT NULL CHECK (objective_basis_points BETWEEN 9000 AND 9999),
  rolling_window_days integer NOT NULL DEFAULT 30 CHECK (rolling_window_days IN (7,30,90)),
  latency_threshold_ms integer,
  warning_budget_percent integer NOT NULL DEFAULT 50 CHECK (warning_budget_percent BETWEEN 1 AND 99),
  critical_budget_percent integer NOT NULL DEFAULT 80 CHECK (critical_budget_percent BETWEEN 2 AND 99),
  fast_burn_rate_threshold_milli integer NOT NULL DEFAULT 14000 CHECK (fast_burn_rate_threshold_milli BETWEEN 1000 AND 100000),
  slow_burn_rate_threshold_milli integer NOT NULL DEFAULT 6000 CHECK (slow_burn_rate_threshold_milli BETWEEN 1000 AND 100000),
  fast_burn_minimum_samples integer NOT NULL DEFAULT 5 CHECK (fast_burn_minimum_samples BETWEEN 1 AND 10000),
  slow_burn_minimum_samples integer NOT NULL DEFAULT 20 CHECK (slow_burn_minimum_samples BETWEEN 1 AND 100000),
  exclude_maintenance boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, automation_id, name),
  FOREIGN KEY (workspace_id, automation_id)
    REFERENCES workspace_automations(workspace_id, id) ON DELETE CASCADE,
  CHECK (critical_budget_percent > warning_budget_percent),
  CHECK (slow_burn_minimum_samples >= fast_burn_minimum_samples),
  CHECK (
    (sli_type = 'availability' AND latency_threshold_ms IS NULL)
    OR (sli_type = 'latency' AND latency_threshold_ms IS NOT NULL AND latency_threshold_ms BETWEEN 50 AND 30000)
  )
);
CREATE INDEX workspace_monitor_slos_active_idx
  ON workspace_monitor_slos(workspace_id, enabled, created_at);

CREATE TABLE workspace_monitor_slo_states (
  workspace_id bigint NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slo_id uuid NOT NULL,
  current_state text NOT NULL DEFAULT 'no_data'
    CHECK (current_state IN ('no_data','healthy','warning','critical','exhausted')),
  fast_burn_active boolean NOT NULL DEFAULT false,
  slow_burn_active boolean NOT NULL DEFAULT false,
  window_start timestamptz,
  window_end timestamptz,
  total_checks integer NOT NULL DEFAULT 0 CHECK (total_checks >= 0),
  good_checks integer NOT NULL DEFAULT 0 CHECK (good_checks >= 0),
  bad_checks integer NOT NULL DEFAULT 0 CHECK (bad_checks >= 0),
  actual_sli_basis_points integer,
  budget_consumed_basis_points integer,
  budget_remaining_basis_points integer,
  fast_burn_rate_milli integer,
  slow_burn_rate_milli integer,
  last_evaluated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, slo_id),
  FOREIGN KEY (workspace_id, slo_id)
    REFERENCES workspace_monitor_slos(workspace_id, id) ON DELETE CASCADE,
  CHECK (good_checks <= total_checks),
  CHECK (bad_checks <= total_checks)
);
CREATE INDEX workspace_monitor_slo_states_recent_idx
  ON workspace_monitor_slo_states(workspace_id, last_evaluated_at DESC);

CREATE TABLE workspace_monitor_slo_events (
  id bigserial PRIMARY KEY,
  workspace_id bigint NOT NULL,
  slo_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'monitor.slo.budget_warning','monitor.slo.budget_critical','monitor.slo.budget_exhausted',
    'monitor.slo.budget_recovered','monitor.slo.fast_burn_started','monitor.slo.fast_burn_recovered',
    'monitor.slo.slow_burn_started','monitor.slo.slow_burn_recovered'
  )),
  previous_state text,
  current_state text,
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 300),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, slo_id)
    REFERENCES workspace_monitor_slos(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX workspace_monitor_slo_events_timeline_idx
  ON workspace_monitor_slo_events(workspace_id, slo_id, created_at DESC);
