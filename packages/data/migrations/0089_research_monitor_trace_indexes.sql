CREATE INDEX workspace_automation_dispatch_signal_trace_idx
  ON workspace_automation_dispatches (workspace_id, signal_id, automation_id);

CREATE INDEX workspace_automation_runs_signal_trace_idx
  ON workspace_automation_runs (workspace_id, signal_id, automation_id);
