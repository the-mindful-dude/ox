DO $$
BEGIN
  IF EXISTS (
    SELECT workflow_run_id
    FROM workspace_automation_dispatch_attempts
    WHERE workflow_run_id IS NOT NULL
    GROUP BY workflow_run_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate_dispatch_attempt_workflow_run_ids_require_manual_reconciliation';
  END IF;
END;
$$;

CREATE UNIQUE INDEX workspace_automation_dispatch_attempt_workflow_run_unique
  ON workspace_automation_dispatch_attempts (workflow_run_id)
  WHERE workflow_run_id IS NOT NULL;
