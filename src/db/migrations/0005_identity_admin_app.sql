CREATE TABLE users (
  id TEXT PRIMARY KEY,
  qq TEXT UNIQUE,
  username TEXT UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('USER', 'ADMIN')),
  password_salt TEXT,
  password_hash TEXT,
  password_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (role = 'USER' AND qq IS NOT NULL AND username IS NULL)
    OR (role = 'ADMIN' AND qq IS NULL AND username IS NOT NULL AND password_salt IS NOT NULL AND password_hash IS NOT NULL)
  )
);

CREATE INDEX idx_users_role_status ON users(role, status);

CREATE TABLE system_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  admin_user_id TEXT UNIQUE REFERENCES users(id),
  initialized_at INTEGER,
  buyer_session_epoch INTEGER NOT NULL DEFAULT 1,
  admin_session_epoch INTEGER NOT NULL DEFAULT 1,
  key_rotation_at INTEGER
);

INSERT INTO system_state (id) VALUES (1);

ALTER TABLE orders ADD COLUMN access_key_setup_action_id TEXT;
ALTER TABLE admin_sessions ADD COLUMN epoch INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN epoch INTEGER NOT NULL DEFAULT 1;

CREATE TABLE admin_app_pairings (
  token_hash TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_admin_app_pairings_expiry ON admin_app_pairings(expires_at);

CREATE TABLE admin_app_devices (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id),
  secret_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  expo_push_token TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX idx_admin_app_devices_admin_status ON admin_app_devices(admin_user_id, status);

CREATE TABLE admin_panel_links (
  token_hash TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id),
  admin_app_device_id TEXT NOT NULL REFERENCES admin_app_devices(id),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_admin_panel_links_expiry ON admin_panel_links(expires_at);
CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at DESC, id DESC);
