INSERT INTO app_users (user_id, email, role, is_active) VALUES
  ('test-driver', 'driver@example.invalid', 'driver', 1),
  ('test-observer', 'observer@example.invalid', 'observer', 1),
  ('test-inactive', 'inactive@example.invalid', 'driver', 0);

INSERT INTO daily_entries (
  entry_id,
  work_date,
  gross_sen,
  hours_hundredths,
  petrol_sen,
  rental_sen,
  other_sen,
  created_by_user_id,
  updated_by_user_id
) VALUES
  ('test-entry-normal', '2026-12-01', 50000, 1000, 5000, 10000, 1700, 'test-driver', 'test-driver'),
  ('test-entry-zero-hours', '2026-12-02', 12000, 0, 2000, 0, 0, 'test-driver', 'test-driver');

INSERT INTO entry_events (
  event_id,
  request_id,
  request_hash,
  entry_id,
  actor_user_id,
  action,
  revision,
  snapshot_json
) VALUES (
  'test-event-created',
  'test-request-created',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'test-entry-normal',
  'test-driver',
  'created',
  1,
  '{"work_date":"2026-12-01","gross_sen":50000,"hours_hundredths":1000,"petrol_sen":5000,"rental_sen":10000,"other_sen":1700}'
);
