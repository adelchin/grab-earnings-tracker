CREATE TABLE app_users (
  user_id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('driver', 'observer')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE daily_entries (
  entry_id TEXT PRIMARY KEY NOT NULL,
  work_date TEXT NOT NULL CHECK (
    length(work_date) = 10
    AND work_date GLOB '????-??-??'
    AND date(work_date, '+0 days') = work_date
  ),
  gross_sen INTEGER NOT NULL
    CHECK (typeof(gross_sen) = 'integer' AND gross_sen >= 0),
  hours_hundredths INTEGER NOT NULL
    CHECK (
      typeof(hours_hundredths) = 'integer'
      AND hours_hundredths BETWEEN 0 AND 2400
    ),
  petrol_sen INTEGER NOT NULL
    CHECK (typeof(petrol_sen) = 'integer' AND petrol_sen >= 0),
  rental_sen INTEGER NOT NULL
    CHECK (typeof(rental_sen) = 'integer' AND rental_sen >= 0),
  other_sen INTEGER NOT NULL
    CHECK (typeof(other_sen) = 'integer' AND other_sen >= 0),
  revision INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(revision) = 'integer' AND revision >= 1),
  created_by_user_id TEXT NOT NULL
    REFERENCES app_users (user_id) ON DELETE RESTRICT,
  updated_by_user_id TEXT NOT NULL
    REFERENCES app_users (user_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT,
  deleted_by_user_id TEXT
    REFERENCES app_users (user_id) ON DELETE RESTRICT,
  CHECK (
    (deleted_at IS NULL AND deleted_by_user_id IS NULL)
    OR (deleted_at IS NOT NULL AND deleted_by_user_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX daily_entries_one_active_per_date
  ON daily_entries (work_date)
  WHERE deleted_at IS NULL;

CREATE TABLE entry_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL CHECK (
    length(request_hash) = 64
    AND request_hash NOT GLOB '*[^0-9a-f]*'
  ),
  entry_id TEXT NOT NULL
    REFERENCES daily_entries (entry_id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL
    REFERENCES app_users (user_id) ON DELETE RESTRICT,
  action TEXT NOT NULL
    CHECK (action IN ('created', 'updated', 'deleted', 'restored')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (entry_id, revision)
);

CREATE INDEX entry_events_by_entry_revision
  ON entry_events (entry_id, revision DESC);

CREATE INDEX entry_events_by_actor_time
  ON entry_events (actor_user_id, occurred_at DESC);

CREATE VIEW active_daily_earnings AS
SELECT
  entry_id,
  work_date,
  gross_sen,
  hours_hundredths,
  petrol_sen,
  rental_sen,
  other_sen,
  gross_sen - petrol_sen - rental_sen - other_sen AS net_sen,
  CASE
    WHEN hours_hundredths = 0 THEN NULL
    ELSE round(
      CAST(gross_sen - petrol_sen - rental_sen - other_sen AS REAL)
        / hours_hundredths,
      2
    )
  END AS net_per_hour_rm,
  revision,
  created_at,
  updated_at
FROM daily_entries
WHERE deleted_at IS NULL;
