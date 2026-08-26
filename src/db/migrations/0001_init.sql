CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  public_token_hash TEXT NOT NULL UNIQUE,
  public_token_wrapped TEXT NOT NULL,
  access_setup_token_hash TEXT UNIQUE,
  qq TEXT NOT NULL,
  product_code TEXT NOT NULL,
  pay_amount_cents INTEGER NOT NULL,
  payment_memo TEXT NOT NULL UNIQUE,
  qr_config_id TEXT NOT NULL,
  qr_payload_snapshot TEXT NOT NULL,
  status TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  submitted_at INTEGER,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  reject_reason TEXT,
  created_at INTEGER NOT NULL,
  CHECK (status IN (
    'PENDING_PAYMENT','AWAITING_REVIEW','APPROVED',
    'REJECTED','EXPIRED','REVIEW_REQUIRED'
  )),
  CHECK (pay_amount_cents > 0)
);

CREATE INDEX idx_orders_status_expiry ON orders(status, expires_at);
CREATE INDEX idx_orders_qq_product ON orders(qq, product_code, created_at DESC);

CREATE TABLE entitlements (
  id TEXT PRIMARY KEY,
  qq TEXT NOT NULL,
  product_code TEXT NOT NULL,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  status TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (qq, product_code)
);

CREATE TABLE credentials (
  qq TEXT PRIMARY KEY,
  salt TEXT NOT NULL,
  access_key_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  qq TEXT NOT NULL,
  device_id_hash TEXT NOT NULL UNIQUE,
  fingerprint_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX idx_devices_qq_status ON devices(qq, status);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  session_id_hash TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL REFERENCES devices(id),
  qq TEXT NOT NULL,
  version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  qq_message_id TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER
);
CREATE UNIQUE INDEX idx_notifications_order_channel
  ON notifications(order_id, channel);

CREATE TABLE qq_bot_admin_bindings (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL UNIQUE,
  user_openid TEXT NOT NULL UNIQUE,
  active_push_enabled INTEGER NOT NULL DEFAULT 1,
  bound_at INTEGER NOT NULL,
  last_event_at INTEGER NOT NULL,
  disabled_at INTEGER
);

CREATE TABLE qq_bot_bind_codes (
  code_hash TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE qq_bot_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

CREATE TABLE qq_bot_review_tokens (
  token_hash TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_action TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  order_id TEXT,
  metadata_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
