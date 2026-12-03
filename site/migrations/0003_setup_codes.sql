CREATE TABLE setup_codes (
  code_hash TEXT PRIMARY KEY,
  handle TEXT NOT NULL REFERENCES users(handle),
  kind TEXT NOT NULL CHECK (kind IN ('script', 'mcp')),
  label TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  payload TEXT
);
CREATE INDEX setup_codes_expires ON setup_codes(expires_at);
CREATE INDEX setup_codes_owner ON setup_codes(handle, used_at, expires_at);
