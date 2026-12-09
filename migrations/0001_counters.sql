-- Mood Mapping: aggregate counters only. No table has a person, an IP, a user agent, a hash or a coordinate.
-- Schema follows the concept page ("Data model (draft)"); city ids are text slugs instead of integers.

CREATE TABLE cities (
  id      TEXT PRIMARY KEY,         -- 'munich'
  name    TEXT NOT NULL,
  country TEXT NOT NULL,            -- ISO code
  tz      TEXT NOT NULL,            -- e.g. Europe/Berlin
  lat     REAL,                     -- city centre only
  lon     REAL
);

INSERT INTO cities (id, name, country, tz, lat, lon) VALUES
  ('munich', 'Munich', 'DE', 'Europe/Berlin', 48.139, 11.575),
  ('starnberg', 'Starnberg', 'DE', 'Europe/Berlin', 47.999, 11.338);

-- the only write path: counters keyed by city, H3 res-8 cell ('' = city-wide), local hour, mood, place type
CREATE TABLE mood_counts (
  city_id    TEXT NOT NULL REFERENCES cities(id),
  cell       TEXT NOT NULL DEFAULT '',
  hour_local TEXT NOT NULL,           -- '2026-12-09T14' in city time
  mood       TEXT NOT NULL,
  place_type TEXT NOT NULL DEFAULT '',
  n          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (city_id, cell, hour_local, mood, place_type)
) WITHOUT ROWID;

-- reasons only at city level (never per cell)
CREATE TABLE reason_counts (
  city_id    TEXT NOT NULL REFERENCES cities(id),
  hour_local TEXT NOT NULL,
  mood       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (city_id, hour_local, mood, reason)
) WITHOUT ROWID;

-- published snapshot pointers (written by the week-2 cron)
CREATE TABLE snapshots (
  city_id      TEXT NOT NULL,
  window       TEXT NOT NULL,         -- 'live' | 'today' | 'week'
  r2_key       TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  PRIMARY KEY (city_id, window)
);
