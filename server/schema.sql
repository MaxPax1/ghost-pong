-- Play data. One row per event; data is JSON.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,          -- ms since epoch (client time for client events)
  src TEXT NOT NULL,            -- 'client' or 'room'
  pid TEXT,                     -- random per-device id
  name TEXT,                    -- name typed in the game
  room TEXT,                    -- 4-letter code, if any
  type TEXT NOT NULL,           -- session, swing, point, join_fail, room_join, ...
  data TEXT
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS events_type ON events (type, ts);
CREATE INDEX IF NOT EXISTS events_pid ON events (pid, ts);
