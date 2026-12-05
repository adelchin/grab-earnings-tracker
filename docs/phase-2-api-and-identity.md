# Phase 2: Secure REST API and identity

Phase 2 adds a Cloudflare Pages Functions API beneath `v2/`. The existing browser-only V1 files remain unchanged. No cloud resources have been created and no deployment has been made. Phase 2.5 tests the functions in Wrangler's local Pages runtime with its local D1 emulator.

## What each component does

- `v2/functions/api/_middleware.js` is the authorization gate for every `/api/*` function. It rejects missing configuration, verifies the Access JWT, checks the matching database environment marker, looks up the verified email in `app_users`, and places only the server-side user ID and role in the request context.
- `v2/functions/_lib/auth.js` validates the `Cf-Access-Jwt-Assertion` signature against Cloudflare Access's rotating JWKS and validates issuer, audience, expiry, not-before, and email. It uses Cloudflare Workers' standard Web Crypto implementation; no JWT package or auth bypass flag is added.
- `v2/functions/_lib/database.js` centralizes D1 binding checks and converts database failures into explicit `503` API responses.
- `v2/functions/_lib/http.js` centralizes JSON response headers, role checks, same-origin mutation checks, request parsing, and error responses.
- `v2/functions/_lib/validation.js` validates dates, integer sen amounts, hours, revisions, and idempotency keys, and builds calculated response snapshots.
- `v2/functions/_lib/business-time.js` calculates reporting windows in the date-only `Asia/Kuala_Lumpur` business calendar. Timestamps remain UTC.
- `v2/functions/api/me.js` returns the authenticated application role and opaque user ID, not the identity email.
- `v2/functions/api/entries/index.js` lists active records and creates records.
- `v2/functions/api/entries/[date].js` updates and soft-deletes records by business date.
- `v2/functions/api/summaries.js` returns weekly or calendar-month totals, total hours, and the weighted hourly rate.
- `v2/functions/api/defaults.js` returns expenses from the most recent prior active entry, or zeroes when there is no prior entry.
- `v2/public/` is the Pages static output only. It contains the V2 browser application and no private records. SQL, docs, fixtures, and tests remain outside the static output.
- `migrations/0002_environment_fence.sql` adds the database's `staging`, `production`, or `unconfigured` marker. The app fails closed unless the Pages environment variable and D1 marker agree.
- `tests/phase2-api.html` and `tests/phase2-api.js` are a manual browser test runner. They generate fictional RS256 test keys at runtime and use an in-memory D1 test double; the test identity and key cannot be enabled by any runtime setting.

## API contract

All API routes require a valid Cloudflare Access JWT in `Cf-Access-Jwt-Assertion`, an active `app_users` row matching its verified email, a configured D1 binding, and a matching environment marker. Unknown or inactive identities receive `403`. Access JWTs are not accepted from cookies or query parameters.

All JSON responses, including errors, use `Cache-Control: no-store, private`. Write methods also require an exact same-origin `Origin` header, `application/json`, and an `Idempotency-Key` UUID. The V2 UI generates one key per save action, stores it with a pending local draft, and reuses it when the driver manually retries an unconfirmed save.

Amounts are represented as integer Malaysian sen to avoid floating-point input and persistence:

| Route | Method | Role | Request/response |
| --- | --- | --- | --- |
| `/api/me` | GET | Driver or Observer | `{ user_id, role }` |
| `/api/entries` | GET | Driver or Observer | `{ entries: [...] }`; optional inclusive `from` and `to` ISO dates must be supplied together |
| `/api/entries` | POST | Driver | `work_date`, `gross_sen`, `hours_hundredths`, `petrol_sen`, `rental_sen`, `other_sen`; returns the saved entry and `replayed` |
| `/api/entries/:date` | PUT | Driver | Same fields plus `expected_revision`; body date must match URL |
| `/api/entries/:date` | DELETE | Driver | `{ expected_revision }`; soft delete, not a physical purge |
| `/api/summaries?period=week&date=YYYY-MM-DD` | GET | Driver or Observer | Monday-start week or calendar month; date is optional and defaults to today's Kuala Lumpur date |
| `/api/defaults` | GET | Driver or Observer | Previous active entry's petrol, rental, and other expenses |

Entry responses include `net_sen`, `net_per_hour_rm` (null at zero hours), and a revision. Summary `total_hours` is decimal hours, while all amounts remain integer sen. Weighted net/hour is total period net sen divided by total hours-hundredths, rounded to two decimal places. Invalid input returns a structured `4xx`; duplicate dates, reused idempotency keys with different payloads, and stale revisions return `409`.

The database write and audit receipt are issued as a D1 batch, which D1 executes transactionally. A unique active-date index is the final duplicate guard; revision-qualified updates are the concurrency guard. A retry with the same key and same request returns the saved audit snapshot. A retry that reuses a key for another operation, user, or payload is rejected.

## Configuration and isolation model

Use a distinct V2 Pages project with project root `v2`, no build command, and output directory `public`. Only `v2/public/` is published as static output. Pages discovers Functions from `v2/functions/`. Keep migrations, documentation, fixtures, and tests outside this project root. Do not change the V1 Pages project or point it at this branch. Confirm the V1 production branch and build settings in the dashboard before any future push; those remote settings were not available to this local task.

The API requires these Pages runtime settings:

| Name | Preview/staging | Production |
| --- | --- | --- |
| `APP_ENVIRONMENT` | `staging` | `production` |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access team origin, e.g. `https://team-name.cloudflareaccess.com` | Same trusted account origin |
| `ACCESS_AUD` | Access application AUD tag | The AUD for that production Access application |
| D1 binding `EARNINGS_DB` | Staging database only | Production database only |

The D1 marker must be explicitly updated to the same environment after the migration. Missing bindings, an `unconfigured` marker, or a marker mismatch prevent the API from serving data. This is a configuration tripwire, not proof of the physical D1 database identity: an administrator could label the wrong D1 database with the wrong marker. Verify each binding's database name and ID independently in the dashboard.

The only checked-in Wrangler config with an invented database ID is `v2/wrangler.local.toml`, which is explicitly local-only and is used by Phase 2.5 tests. No production database ID, authentication bypass, real email, or financial data is included in deployable application code.

## Local API and schema tests

From the repository root, start the built-in server:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Open `http://127.0.0.1:8000/tests/phase2-api.html` in a modern browser. It reports individual results for driver and observer access, unauthenticated/invalid/expired/tampered JWTs, unknown and inactive roles, duplicate dates, idempotent retry, stale concurrent updates, soft deletion, input validation, zero hours, summaries, business-date boundaries, database failures, and environment mismatch. Test identities use `.invalid` and keypairs are generated only in memory. The existing schema test remains:

```powershell
python -m unittest discover -s tests -p test_d1_schema.py -v
```

The browser API harness uses a test double. `npm.cmd test` from `v2/` runs the separate Phase 2.5 suite against Wrangler's local Pages runtime and local D1 emulator; that suite applies the checked-in migrations and fictional seed, then tests real HTTP routing, D1 constraints and transactional writes. It generates an RSA signing keypair and injects only its public key into a temporary copy of the auth module. In that copy, configuration validation and JWKS lookup are redirected to the local public key; the production JWT parsing, RS256 signature verification, and claims checks remain unchanged. The private key stays in memory, and the temporary runtime files and D1 state are ignored by Git.

These local tests do not contact Cloudflare Access and cannot prove deployed Pages behavior, the remote Access JWKS service, quotas, account bindings, or hostname coverage. Those require staging acceptance tests after separate approval and resource setup. Neither test suite should be opened on a public host.

## Verified Cloudflare feasibility and references

The implementation follows current official Cloudflare documentation checked for this phase:

- [Access JWT validation](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) specifies `Cf-Access-Jwt-Assertion`, the team JWKS endpoint, key rotation, issuer, AUD, `exp`, and `nbf`.
- [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) documents the runtime's standard `crypto.subtle` implementation used for RS256 verification.
- [Pages Functions routing](https://developers.cloudflare.com/pages/functions/routing/) documents file-based and bracket-parameter routes.
- [Pages Functions bindings](https://developers.cloudflare.com/pages/functions/bindings/) documents production and preview bindings.
- [Pages build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/) documents project root and output-directory configuration.
- [D1 database API](https://developers.cloudflare.com/d1/worker-api/d1-database/) documents parameterized prepared statements and atomic ordered `batch()` execution.
- [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) says Functions consume Workers request quota; [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) lists the Free-plan daily row and storage quotas.

The Cloudflare documentation presently lists Workers Free at 100,000 Workers requests/day, D1 Free at 5 million rows read/day, 100,000 rows written/day, and 5 GB storage shared across databases. These quotas and Zero Trust feature eligibility can change and must be reconfirmed before enabling production. Exceeding or changing the account's plan/limits can invalidate a $0 target.
