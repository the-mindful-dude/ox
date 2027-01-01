ALTER TABLE publishing_jobs
  DROP CONSTRAINT IF EXISTS publishing_jobs_status_check;

ALTER TABLE publishing_jobs
  ADD CONSTRAINT publishing_jobs_status_check
  CHECK (status IN (
    'queued',
    'running',
    'publishing',
    'succeeded',
    'failed',
    'cancelled',
    'uncertain'
  ));
