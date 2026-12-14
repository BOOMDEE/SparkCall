PRAGMA foreign_keys = ON;
ALTER TABLE oidc_transactions ADD COLUMN browser_hash TEXT;
UPDATE oidc_transactions SET browser_hash=state_hash WHERE browser_hash IS NULL;
CREATE TABLE IF NOT EXISTS oidc_pending_bindings (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  browser_hash TEXT NOT NULL,
  pending_hash TEXT NOT NULL UNIQUE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending','reauthenticated','consumed','cancelled','expired')),
  reauthenticated_at TEXT,
  reauth_expires_at TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oidc_pending_lookup ON oidc_pending_bindings(pending_hash, browser_hash, status, expires_at);
