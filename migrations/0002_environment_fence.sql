CREATE TABLE app_environment (
  environment_key TEXT PRIMARY KEY NOT NULL
    CHECK (environment_key = 'deployment'),
  environment_name TEXT NOT NULL
    CHECK (environment_name IN ('unconfigured', 'staging', 'production')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO app_environment (environment_key, environment_name)
VALUES ('deployment', 'unconfigured');
