-- Plausibility: each counter row also carries a coarse risk flag (0 = plausible, 1 = the edge's country/region
-- doesn't match the chosen city). It's a key dimension of the counter, not a property of a person.
CREATE TABLE mood_counts_v2 (
  city_id    TEXT NOT NULL REFERENCES cities(id),
  cell       TEXT NOT NULL DEFAULT '',
  hour_local TEXT NOT NULL,
  mood       TEXT NOT NULL,
  place_type TEXT NOT NULL DEFAULT '',
  risk       INTEGER NOT NULL DEFAULT 0,
  n          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (city_id, cell, hour_local, mood, place_type, risk)
) WITHOUT ROWID;
INSERT INTO mood_counts_v2 (city_id, cell, hour_local, mood, place_type, risk, n)
  SELECT city_id, cell, hour_local, mood, place_type, 0, n FROM mood_counts;
DROP TABLE mood_counts;
ALTER TABLE mood_counts_v2 RENAME TO mood_counts;
CREATE INDEX mood_counts_city_hour ON mood_counts (city_id, hour_local);
CREATE INDEX reason_counts_city_hour ON reason_counts (city_id, hour_local);

-- How much the snapshot job held back (totals per city and run; no cells, no people).
CREATE TABLE quarantine_stats (
  city_id      TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  held_n       INTEGER NOT NULL,
  PRIMARY KEY (city_id, generated_at)
);
