CREATE TABLE mcp_keys (
  key_hash TEXT PRIMARY KEY,
  handle TEXT NOT NULL REFERENCES users(handle),
  label TEXT,
  created_at INTEGER,
  revoked_at INTEGER,
  last_seen INTEGER DEFAULT 0
);
CREATE INDEX mcp_keys_active ON mcp_keys(handle, label) WHERE revoked_at IS NULL;

ALTER TABLE requests ADD COLUMN booker_handle TEXT REFERENCES users(handle);
CREATE INDEX requests_booker ON requests(booker_handle, id) WHERE booker_handle IS NOT NULL;
