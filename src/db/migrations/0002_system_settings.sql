CREATE TABLE system_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  product_name TEXT NOT NULL,
  pay_amount_cents INTEGER NOT NULL CHECK (pay_amount_cents > 0),
  qr_payload TEXT NOT NULL,
  qr_config_id TEXT NOT NULL,
  order_ttl_ms INTEGER NOT NULL CHECK (order_ttl_ms > 0),
  review_ttl_ms INTEGER NOT NULL CHECK (review_ttl_ms > 0),
  new_orders_enabled INTEGER NOT NULL CHECK (new_orders_enabled IN (0, 1)),
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
