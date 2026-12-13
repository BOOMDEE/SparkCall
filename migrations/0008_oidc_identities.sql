PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS oidc_identities (
  issuer TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, PRIMARY KEY (issuer, subject), UNIQUE(user_id, issuer)
);
CREATE TABLE IF NOT EXISTS oidc_transactions (
  id TEXT PRIMARY KEY, state_hash TEXT NOT NULL UNIQUE, nonce TEXT NOT NULL, code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oidc_transactions_expiry ON oidc_transactions(expires_at);
