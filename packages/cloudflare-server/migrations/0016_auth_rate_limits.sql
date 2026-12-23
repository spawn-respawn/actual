-- Durable failed-login accounting for login and bootstrap rate limiting.
CREATE TABLE auth_rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0)
);

CREATE INDEX auth_rate_limits_window ON auth_rate_limits(window_start);
