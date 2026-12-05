# Phase 1: D1 schema and environment isolation

This phase defines and locally tests the database only. It does not create Cloudflare resources, deploy the site, add authentication, move data, or change V1. All dates in the database are business dates in `Asia/Kuala_Lumpur`; database timestamps are stored in UTC.

## Files in this phase

- `migrations/0001_initial_d1_schema.sql` is the first versioned D1 schema. It defines users, daily entries, an audit/idempotency event log, a calculated earnings view, constraints, and indexes.
- `tests/fixtures/d1_fictional_seed.sql` inserts two fictional users and fictional earnings rows for repeatable tests. The `.invalid` email domain is reserved and must never be replaced with real addresses in source control.
- `tests/test_d1_schema.py` uses only Python's standard `sqlite3` and `unittest` modules to apply the migration and test the schema locally. It does not connect to Cloudflare.
- `docs/phase-1-database-and-environments.md` (this document) records the data model, environment boundaries, deployment safeguards, and manual Cloudflare setup steps.

No `wrangler.jsonc` is included yet: Cloudflare database IDs do not exist until databases are created in the account. Adding placeholder IDs could be mistaken for deployable configuration. A V2-only Wrangler configuration can be added after resource creation is separately approved. It must never be added to or used by the V1 Pages project.

## Data model

### `app_users`

| Column | Meaning |
| --- | --- |
| `user_id` | Application-generated stable identifier, primary key. |
| `email` | Identity matched to a verified Cloudflare Access identity; unique without case sensitivity. Configure actual identities in Cloudflare and the database console only, never in SQL fixtures or Git. |
| `role` | `driver` or `observer`, constrained by the database. The API must enforce the role for every operation. |
| `is_active` | Allows an account to be disabled without losing its audit history. |
| `created_at` | UTC creation timestamp. |

### `daily_entries`

Each active row is one driver's record for one Kuala Lumpur business date.

| Column | Meaning |
| --- | --- |
| `entry_id` | Stable application-generated identifier. |
| `work_date` | ISO `YYYY-MM-DD` business date in `Asia/Kuala_Lumpur`; date-only values are not converted to UTC. |
| `gross_sen`, `petrol_sen`, `rental_sen`, `other_sen` | Non-negative integer Malaysian sen. Integer storage avoids fractional-sen arithmetic. |
| `hours_hundredths` | Driven hours stored in hundredths of an hour, from 0 through 24 hours. |
| `revision` | Positive integer incremented for each accepted change; supports optimistic concurrency checks in the API. |
| `created_by_user_id`, `updated_by_user_id` | User references for accountability. |
| `created_at`, `updated_at` | UTC timestamps, supplied/updated by the API or defaulted to UTC by SQLite. |
| `deleted_at`, `deleted_by_user_id` | Nullable soft-delete fields. A deleted entry is hidden from normal summaries but retained for recovery/audit. Both fields must be set together. |

The partial unique index allows only one **active** row per `work_date`. Soft-deleting an entry frees that date for a corrected replacement without erasing the original.

### `entry_events`

Append-only change history: event and actor IDs, entry ID, action, revision, UTC time, and a JSON snapshot. The unique `request_id` and request hash also provide the database record needed for safe retry deduplication: the future API must atomically record the event with the entry change and return the prior result for a matching retry. Reusing an idempotency key with a different request hash must be rejected.

Audit snapshots contain financial values, so they require the same access controls and retention protections as active entries.

### `active_daily_earnings` view

Calculates net sen as gross minus expenses. It calculates `net_per_hour_rm` from net sen divided by hundredths of an hour; these units cancel to RM/hour. The rate is `NULL` for zero driving hours. Deleted rows are excluded. The API should use this view for reads and calculate/validate writes server-side.

### Constraints and indexes

- Checks validate the date shape and real calendar date, role values, non-negative integer sen values, hours range, positive revision, and paired soft-delete fields.
- Foreign keys prevent entries/events from referring to unknown users.
- A partial unique index enforces one active entry per business date.
- The partial unique date index also supports active-date lookups; audit indexes support entry and actor history without adding a separate redundant date index.
- `request_id` is unique; `request_hash` must be a lowercase SHA-256 hex string.
- The view keeps derived net and hourly values out of the stored source-of-truth fields.

## Environment and deployment controls

| Environment | GitHub source | Pages project | D1 database | Data |
| --- | --- | --- | --- | --- |
| Existing V1 | Existing configuration, unchanged | Existing V1 project, unchanged | No V2 D1 binding | Existing production data |
| V2 preview/testing | `feature/shared-earnings` | New V2-only Pages project | `grab-earnings-v2-staging` | Fictional/test data only |
| V2 production | A protected `v2-production` branch created only for an approved release | New V2-only Pages project | `grab-earnings-v2-production` | Real records only after acceptance and explicit production approval |

Controls:

1. Phase 1 work stays on the existing `feature/shared-earnings` branch. Do not merge it into `main` or push/deploy it as part of this phase.
2. Leave the existing V1 Cloudflare Pages project, connected repository, production branch, bindings, custom domains, and deployment settings unchanged.
3. Before any future push, an account administrator must verify which branch V1 actually deploys. If V1 deploys `feature/shared-earnings`, stop and obtain an isolation decision before pushing; this phase does not change V1 settings.
4. When separately approved, connect a **new, uniquely named V2 Pages project** to the same private repository. Its preview deployments use only the staging D1 binding. Never bind staging or production D1 to V1.
5. Keep `feature/shared-earnings` as the development source. Promote an accepted commit to a separate protected `v2-production` branch by reviewed pull request; do not merge V2 into V1's production branch as a shortcut.
6. Require the local schema tests and later API/security checks to pass before promotion. Require review for production-branch changes and disable direct pushes where repository permissions allow.
7. Cloudflare automatic deployments must be configured on the V2 project only. Preview deployments must be Access-protected before they contain any non-fictional data. Production D1 must not be provisioned or bound until production release is explicitly approved.
8. Configure preview and production bindings separately in the V2 Pages project. Cloudflare Pages bindings are environment-specific and take effect after redeployment. The binding name can be the same (for example `EARNINGS_DB`), but the selected database must differ.
9. Keep D1 IDs and environment-specific configuration in the V2 deployment configuration after Cloudflare creates the resources. IDs are identifiers, not credentials; never put API tokens or personal emails in source control.

The V1 production branch is not inferred from the local Git branch name. The Cloudflare dashboard must be checked before the first remote branch update. Pages can automatically create preview deployments from repository pushes, so protecting the V2 project and its previews is part of the deployment gate, not a later optional hardening step.

## Create and configure D1 in the Cloudflare dashboard

These are instructions for a later, separately approved resource-setup phase. No cloud resources have been created for Phase 1.

### Create the staging database

1. Sign in to the correct Cloudflare account and verify the account name before making changes.
2. Open **Workers & Pages** → **D1 SQL database** and choose **Create database**.
3. Name it `grab-earnings-v2-staging`. Do not reuse a V1 database.
4. Copy the generated database ID into the approved V2-only configuration process. Do not paste the ID into V1 settings.
5. Apply the checked-in migration using Wrangler's D1 migrations workflow and the **database name**, not a generic binding name. This records the applied migration in D1's migration history. Do not manually run the migration in the SQL console for a database managed by Wrangler, as that bypasses migration tracking.
6. Use the D1 dashboard console to inspect the resulting tables and view. Do not insert actual driver records during schema verification.

### Create and bind production D1 (only after release approval)

1. Repeat the database-creation steps with the name `grab-earnings-v2-production`; keep it separate from staging.
2. Apply the same reviewed migration history to this database using its exact database name. Verify the selected name and account before running a remote migration.
3. In **Workers & Pages** → the **V2 Pages project only** → **Settings** → **Bindings** → **Add** → **D1 database**, add binding `EARNINGS_DB`.
4. Select the **Preview** environment and bind `EARNINGS_DB` to `grab-earnings-v2-staging`.
5. Select the **Production** environment and bind `EARNINGS_DB` to `grab-earnings-v2-production`.
6. Verify both environment names and database selections, then redeploy the V2 project so the bindings take effect. Do not select or edit the V1 project.
7. Run a harmless health/schema check against each environment and confirm the staging and production databases are distinct before enabling API writes.

Cloudflare's dashboard permits D1 creation and Pages binding configuration. Wrangler migrations are recommended for applying the versioned SQL and maintaining migration history. See [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/), [Pages D1 bindings](https://developers.cloudflare.com/pages/functions/bindings/#d1-databases), and [Pages Git integration](https://developers.cloudflare.com/pages/configuration/git-integration/).

## Run the local integrity tests

From the repository root:

```powershell
python -m unittest discover -s tests -p test_d1_schema.py -v
```

The tests use an in-memory SQLite database and fictional rows only. They check calculated net/hour values, zero-hour handling, date and numeric constraints, duplicate active dates, soft deletion, foreign keys, roles, request-id uniqueness, and audit JSON. They do not prove that a future D1 deployment or API is configured correctly; those need separate staging acceptance tests.
