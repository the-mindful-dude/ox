CREATE TABLE agent_api_rate_limits (
  bucket_hash CHAR(64) NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (bucket_hash, window_start)
);
CREATE INDEX agent_api_rate_limits_window_idx
  ON agent_api_rate_limits (window_start);
