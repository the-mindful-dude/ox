-- Fencing token prevents a stale workflow worker from committing after
-- an expired lease has been reassigned to a newer worker.
ALTER TABLE workspace_agent_runs
  ADD COLUMN lease_token TEXT;

CREATE INDEX workspace_agent_runs_expired_lease_idx
  ON workspace_agent_runs (lease_expires_at, id)
  WHERE status = 'running' AND lease_expires_at IS NOT NULL;

CREATE INDEX workspace_agent_outbox_dispatch_idx
  ON workspace_agent_outbox (available_at, claimed_at, id)
  WHERE completed_at IS NULL;
