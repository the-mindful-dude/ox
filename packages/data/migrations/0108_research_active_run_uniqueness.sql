DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM research_runs
    WHERE status IN ('queued', 'running')
    GROUP BY workspace_id, source_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot enforce one active research run per workspace/source: duplicate active runs exist; reconcile them before applying migration 0108.';
  END IF;
END $$;

CREATE UNIQUE INDEX research_runs_one_active_per_source_unique
  ON research_runs (workspace_id, source_id)
  WHERE status IN ('queued', 'running');
