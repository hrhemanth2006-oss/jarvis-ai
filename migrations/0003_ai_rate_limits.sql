CREATE TABLE IF NOT EXISTS jarvis_api_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count > 0)
);
CREATE INDEX IF NOT EXISTS idx_jarvis_api_rate_limits_window
  ON jarvis_api_rate_limits(window_started_at);
