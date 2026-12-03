CREATE TABLE users (
  handle TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tz TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  card_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  slots_updated_at INTEGER,
  slots_expires_at INTEGER
);

CREATE TABLE slots (
  handle TEXT NOT NULL REFERENCES users(handle),
  start INTEGER NOT NULL,
  end INTEGER NOT NULL CHECK (end > start),
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (handle, start, end)
);
CREATE INDEX slots_expiry ON slots (expires_at);

CREATE TABLE requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  handle TEXT NOT NULL REFERENCES users(handle),
  thread TEXT NOT NULL UNIQUE,
  from_name TEXT NOT NULL,
  from_reply TEXT NOT NULL,
  from_agent TEXT NOT NULL,
  title TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  mode TEXT NOT NULL,
  place TEXT NOT NULL,
  slot_start INTEGER NOT NULL,
  slot_end INTEGER NOT NULL CHECK (slot_end > slot_start),
  note TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'declined', 'counter', 'expired')),
  status_token_hash TEXT NOT NULL,
  counter_slots_json TEXT,
  contact_json TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  purge_at INTEGER NOT NULL
);
CREATE INDEX requests_inbox ON requests (handle, status, created_at);
CREATE INDEX requests_purge ON requests (purge_at);

CREATE TABLE rate (
  key TEXT NOT NULL,
  window INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);
CREATE INDEX rate_expiry ON rate (window);

-- Keep the free portions of windows when a booking is confirmed.
CREATE TRIGGER remove_confirmed_slot AFTER UPDATE OF status ON requests
WHEN OLD.status = 'pending' AND NEW.status = 'confirmed'
BEGIN
  INSERT INTO slots (handle, start, end, updated_at, expires_at)
    SELECT handle, start, NEW.slot_start, updated_at, expires_at FROM slots
    WHERE handle = NEW.handle AND start < NEW.slot_start AND end > NEW.slot_start;
  INSERT INTO slots (handle, start, end, updated_at, expires_at)
    SELECT handle, NEW.slot_end, end, updated_at, expires_at FROM slots
    WHERE handle = NEW.handle AND start < NEW.slot_end AND end > NEW.slot_end;
  DELETE FROM slots
    WHERE handle = NEW.handle AND start < NEW.slot_end AND end > NEW.slot_start;
END;
