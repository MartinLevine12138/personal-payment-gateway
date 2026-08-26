CREATE TABLE admin_sessions (
  session_id_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX idx_admin_sessions_expiry ON admin_sessions(expires_at);
