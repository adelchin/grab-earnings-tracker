import sqlite3
import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "migrations" / "0001_initial_d1_schema.sql"
ENVIRONMENT_MIGRATION = ROOT / "migrations" / "0002_environment_fence.sql"
FIXTURE = ROOT / "tests" / "fixtures" / "d1_fictional_seed.sql"
CREATE_FUNCTION = ROOT / "v2" / "functions" / "api" / "entries" / "index.js"
MUTATE_FUNCTION = ROOT / "v2" / "functions" / "api" / "entries" / "[date].js"


def sql_constant(path, name):
    source = path.read_text(encoding="utf-8")
    match = re.search(rf"const {re.escape(name)} = `([\s\S]*?)`;", source)
    if not match:
        raise AssertionError(f"Could not find SQL constant {name} in {path}")
    return match.group(1).strip()


class D1SchemaIntegrityTests(unittest.TestCase):
    def setUp(self):
        self.connection = sqlite3.connect(":memory:")
        self.connection.execute("PRAGMA foreign_keys = ON")
        self.connection.executescript(MIGRATION.read_text(encoding="utf-8"))
        self.connection.executescript(ENVIRONMENT_MIGRATION.read_text(encoding="utf-8"))
        self.connection.executescript(FIXTURE.read_text(encoding="utf-8"))

    def tearDown(self):
        self.connection.close()

    def insert_entry(self, **overrides):
        values = {
            "entry_id": "test-insert",
            "work_date": "2026-12-03",
            "gross_sen": 10000,
            "hours_hundredths": 500,
            "petrol_sen": 1000,
            "rental_sen": 0,
            "other_sen": 0,
            "created_by_user_id": "test-driver",
            "updated_by_user_id": "test-driver",
        }
        values.update(overrides)
        columns = ", ".join(values)
        placeholders = ", ".join("?" for _ in values)
        self.connection.execute(
            f"INSERT INTO daily_entries ({columns}) VALUES ({placeholders})",
            tuple(values.values()),
        )

    def test_view_calculates_net_and_weighted_daily_rate(self):
        net_sen, hourly_rate = self.connection.execute(
            """
            SELECT net_sen, net_per_hour_rm
            FROM active_daily_earnings
            WHERE entry_id = 'test-entry-normal'
            """
        ).fetchone()
        self.assertEqual(net_sen, 33300)
        self.assertEqual(hourly_rate, 33.3)

    def test_zero_hours_has_no_hourly_rate(self):
        net_sen, hourly_rate = self.connection.execute(
            """
            SELECT net_sen, net_per_hour_rm
            FROM active_daily_earnings
            WHERE entry_id = 'test-entry-zero-hours'
            """
        ).fetchone()
        self.assertEqual(net_sen, 10000)
        self.assertIsNone(hourly_rate)

    def test_negative_hourly_rate_rounds_half_a_cent_away_from_zero(self):
        self.insert_entry(
            entry_id="test-entry-negative-rounding",
            work_date="2026-12-04",
            gross_sen=0,
            hours_hundredths=200,
            petrol_sen=247,
        )
        hourly_rate = self.connection.execute(
            "SELECT net_per_hour_rm FROM active_daily_earnings WHERE entry_id = ?",
            ("test-entry-negative-rounding",),
        ).fetchone()[0]
        self.assertEqual(hourly_rate, -1.24)

    def test_rejects_negative_or_fractional_sen_values(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(gross_sen=-1)
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(gross_sen=100.5)

    def test_rejects_invalid_dates_and_hours_outside_one_day(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(work_date="2026-02-31")
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(hours_hundredths=2401)

    def test_allows_only_one_active_entry_per_business_date(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(
                entry_id="test-duplicate",
                work_date="2026-12-01",
            )

    def test_soft_delete_preserves_audit_history_and_releases_date(self):
        self.connection.execute(
            """
            UPDATE daily_entries
            SET deleted_at = '2026-12-03T08:00:00.000Z',
                deleted_by_user_id = 'test-driver'
            WHERE entry_id = 'test-entry-normal'
            """
        )
        self.assertEqual(
            self.connection.execute(
                "SELECT COUNT(*) FROM active_daily_earnings WHERE work_date = '2026-12-01'"
            ).fetchone()[0],
            0,
        )
        self.insert_entry(
            entry_id="test-replacement",
            work_date="2026-12-01",
        )
        self.assertEqual(
            self.connection.execute(
                "SELECT COUNT(*) FROM entry_events WHERE entry_id = 'test-entry-normal'"
            ).fetchone()[0],
            1,
        )

    def test_rejects_invalid_role_and_unknown_user_references(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                "INSERT INTO app_users (user_id, email, role) VALUES (?, ?, ?)",
                ("test-admin", "admin@example.invalid", "admin"),
            )
        with self.assertRaises(sqlite3.IntegrityError):
            self.insert_entry(
                entry_id="test-unknown-user",
                created_by_user_id="not-configured",
            )

    def test_request_id_is_unique_for_retry_deduplication(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                """
                INSERT INTO entry_events (
                  event_id, request_id, request_hash, entry_id,
                  actor_user_id, action, revision, snapshot_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "test-event-retry",
                    "test-request-created",
                    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "test-entry-normal",
                    "test-driver",
                    "updated",
                    2,
                    '{"work_date":"2026-12-01"}',
                ),
            )

    def test_request_hash_must_be_lowercase_sha256_hex(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                """
                INSERT INTO entry_events (
                  event_id, request_id, request_hash, entry_id,
                  actor_user_id, action, revision, snapshot_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "test-event-invalid-hash",
                    "test-request-invalid-hash",
                    "not-a-sha256-hash",
                    "test-entry-normal",
                    "test-driver",
                    "updated",
                    2,
                    '{"work_date":"2026-12-01"}',
                ),
            )

    def test_rejects_invalid_audit_json(self):
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                """
                INSERT INTO entry_events (
                  event_id, request_id, request_hash, entry_id,
                  actor_user_id, action, revision, snapshot_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "test-event-invalid-json",
                    "test-request-invalid-json",
                    "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
                    "test-entry-normal",
                    "test-driver",
                    "updated",
                    2,
                    "not json",
                ),
            )

    def test_environment_marker_starts_unconfigured_and_rejects_unknown_environments(self):
            marker = self.connection.execute(
                "SELECT environment_name FROM app_environment WHERE environment_key = 'deployment'"
            ).fetchone()[0]
            self.assertEqual(marker, "unconfigured")
            with self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute(
                    "UPDATE app_environment SET environment_name = 'development' WHERE environment_key = 'deployment'"
                )

    def test_environment_marker_has_one_fixed_key(self):
            with self.assertRaises(sqlite3.IntegrityError):
                self.connection.execute(
                    "INSERT INTO app_environment (environment_key, environment_name) VALUES ('other', 'staging')"
                )

    def test_api_create_sql_and_audit_write_are_gated_by_successful_unique_insert(self):
            insert_entry = sql_constant(CREATE_FUNCTION, "INSERT_ENTRY")
            insert_event = sql_constant(CREATE_FUNCTION, "INSERT_EVENT_IF_CHANGED")
            values = (
                "api-entry-1", "2026-12-10", 50000, 1000, 5000, 10000, 1700,
                "test-driver", "test-driver", "2026-12-10T08:00:00.000Z",
                "2026-12-10T08:00:00.000Z",
            )
            self.connection.execute(insert_entry, values)
            event_values = (
                "api-event-1", "api-request-1", "d" * 64, "test-driver", "created",
                '{"work_date":"2026-12-10"}', "2026-12-10T08:00:00.000Z",
                "api-entry-1", 1,
            )
            self.connection.execute(insert_event, event_values)
            self.assertEqual(
                self.connection.execute(
                    "SELECT COUNT(*) FROM entry_events WHERE request_id = 'api-request-1'"
                ).fetchone()[0],
                1,
            )

            duplicate_values = (
                "api-entry-duplicate", "2026-12-10", 50000, 1000, 5000, 10000, 1700,
                "test-driver", "test-driver", "2026-12-10T08:01:00.000Z",
                "2026-12-10T08:01:00.000Z",
            )
            self.connection.execute(insert_entry, duplicate_values)
            self.connection.execute(insert_event, (
                "api-event-duplicate", "api-request-duplicate", "e" * 64, "test-driver",
                "created", '{"work_date":"2026-12-10"}', "2026-12-10T08:01:00.000Z",
                "api-entry-duplicate", 1,
            ))
            self.assertEqual(
                self.connection.execute(
                    "SELECT COUNT(*) FROM daily_entries WHERE entry_id LIKE 'api-entry-%'"
                ).fetchone()[0],
                1,
            )
            self.assertEqual(
                self.connection.execute(
                    "SELECT COUNT(*) FROM entry_events WHERE request_id = 'api-request-duplicate'"
                ).fetchone()[0],
                0,
            )

    def test_api_revision_guard_records_only_successful_update_and_delete(self):
            update_sql = sql_constant(MUTATE_FUNCTION, "WRITE_RECORD")
            delete_sql = sql_constant(MUTATE_FUNCTION, "WRITE_DELETE")
            event_sql = sql_constant(MUTATE_FUNCTION, "INSERT_EVENT_IF_CHANGED")
            self.connection.execute(update_sql, (
                51000, 1000, 5000, 10000, 1700, "test-driver",
                "2026-12-10T08:00:00.000Z", "2026-12-01", 1,
            ))
            self.connection.execute(event_sql, (
                "api-update-event", "api-update-request", "f" * 64, "test-driver",
                "updated", '{"revision":2}', "2026-12-10T08:00:00.000Z",
                "2026-12-01", 2,
            ))
            self.connection.execute(update_sql, (
                52000, 1000, 5000, 10000, 1700, "test-driver",
                "2026-12-10T08:01:00.000Z", "2026-12-01", 1,
            ))
            self.connection.execute(event_sql, (
                "api-stale-event", "api-stale-request", "a" * 64, "test-driver",
                "updated", '{"revision":2}', "2026-12-10T08:01:00.000Z",
                "2026-12-01", 2,
            ))
            row = self.connection.execute(
                "SELECT revision, gross_sen FROM daily_entries WHERE entry_id = 'test-entry-normal'"
            ).fetchone()
            self.assertEqual(row, (2, 51000))
            self.assertEqual(
                self.connection.execute(
                    "SELECT COUNT(*) FROM entry_events WHERE entry_id = 'test-entry-normal'"
                ).fetchone()[0],
                2,
            )

            self.connection.execute(delete_sql, (
                "2026-12-10T08:02:00.000Z", "test-driver", "test-driver",
                "2026-12-10T08:02:00.000Z", "2026-12-01", 2,
            ))
            self.connection.execute(event_sql, (
                "api-delete-event", "api-delete-request", "b" * 64, "test-driver",
                "deleted", '{"revision":3}', "2026-12-10T08:02:00.000Z",
                "2026-12-01", 3,
            ))
            self.assertEqual(
                self.connection.execute(
                    "SELECT deleted_at IS NOT NULL, revision FROM daily_entries WHERE entry_id = 'test-entry-normal'"
                ).fetchone(),
                (1, 3),
            )


if __name__ == "__main__":
    unittest.main()
