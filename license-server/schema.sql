-- OwnGen license service (Cloudflare D1). Apply with:
--   npx wrangler@4 d1 execute owngen-licenses --remote --file=schema.sql
-- License keys are never stored: key_hash is SHA-256("owngen-license-v1:" + KEY), see scripts/key-hash.mjs.
-- device is the app's pseudonymous device ID (a SHA-256 hash made on the PC).

CREATE TABLE IF NOT EXISTS activations (
  key_hash   TEXT NOT NULL,
  device     TEXT NOT NULL,
  sale_id    TEXT,               -- Gumroad sale ID, to match a support request with a purchase
  created_at INTEGER NOT NULL,   -- ms since 1970
  last_seen  INTEGER NOT NULL,
  app        TEXT,               -- app version that last checked in
  PRIMARY KEY (key_hash, device)
);

-- Keys whose purchase was refunded, charged back or lost a dispute.
CREATE TABLE IF NOT EXISTS revoked (
  key_hash TEXT PRIMARY KEY,
  reason   TEXT NOT NULL,
  at       INTEGER NOT NULL
);

-- What happened to each key (activate, reactivate, deactivate, revoked, support_release), for support and for
-- limiting how often one key moves between PCs.
CREATE TABLE IF NOT EXISTS events (
  at       INTEGER NOT NULL,
  key_hash TEXT NOT NULL,
  device   TEXT NOT NULL,
  action   TEXT NOT NULL,
  app      TEXT
);
CREATE INDEX IF NOT EXISTS events_key ON events (key_hash, action, at);
