# Phase 2.5: Local Cloudflare runtime integration tests

This phase exercises the V2 Pages Functions over HTTP using Wrangler's local runtime and local D1 emulator. It does not create Cloudflare resources, use a remote database, deploy, or change V1.

## Verify the installed tools

Run these commands from `v2/`:

```powershell
node --version
npm.cmd --version
.\node_modules\.bin\wrangler.cmd --version
npm.cmd ls wrangler --depth=0
```

- `node --version` and `npm.cmd --version` verify the installed Node.js and npm executables. `npm.cmd` selects npm's Windows command shim instead of PowerShell's script shim, which may be blocked by the local execution policy.
- `.\node_modules\.bin\wrangler.cmd --version` verifies the project-local Wrangler executable, not a global copy.
- `npm.cmd ls wrangler --depth=0` confirms the installed package agrees with `v2/package.json` and `v2/package-lock.json`.

The lockfile pins Wrangler to `4.171.0`. No install or lockfile update is needed when the local dependency is already present.

## Local Wrangler configuration

[`v2/wrangler.local.toml`](../v2/wrangler.local.toml) is deliberately separate from a deployment configuration. It names only the local V2 Pages project and sets:

- `pages_build_output_dir = "./public"` so only the public placeholder is served as static content.
- A fixed compatibility date for repeatable local tests.
- Fictional staging values for `APP_ENVIRONMENT`, `ACCESS_TEAM_DOMAIN`, and `ACCESS_AUD`.
- The `EARNINGS_DB` binding to `grab-earnings-v2-local-only`, with the fictional UUID `00000000-0000-4000-8000-000000000025`.
- `migrations_dir = "../migrations"` to use only the repository's existing SQL migrations.

The local database ID is not a real Cloudflare resource ID. The test runner always passes Wrangler's `--local` option to D1 commands and stores emulator state under `v2/.wrangler/`. The copied runtime configuration uses the same fictional ID and the local migration path. Do not use this file with deployment commands.

## Run the runtime suite

From `v2/`:

```powershell
npm.cmd test
```

The script in `v2/package.json` runs `tests/phase2-runtime.mjs`. It performs these steps:

1. Generates a fictional RSA keypair in memory.
2. Copies `v2/functions/` and `v2/public/` into a temporary directory under `v2/.wrangler/`. In that temporary copy only, the auth module's Cloudflare team-domain configuration and JWKS lookup resolve to the generated public key. The production implementation of JWT parsing, RS256 verification, issuer/audience checks, and time claims is otherwise used unchanged. The private key is never written to disk or included in the repository.
3. Applies `0001_initial_d1_schema.sql` and `0002_environment_fence.sql` using `wrangler d1 migrations apply ... --local --persist-to ... --config wrangler.toml`.
4. Marks the local database `staging` and loads `tests/fixtures/d1_fictional_seed.sql` using `wrangler d1 execute ... --local`. Both operations target the local emulator explicitly.
5. Starts `wrangler pages dev ./public --ip 127.0.0.1 --port ... --persist-to ... --d1 EARNINGS_DB=<fictional UUID>` with explicit local bindings, then sends actual HTTP requests to the Pages Functions.
6. Starts a second loopback Pages process with `APP_ENVIRONMENT=production` while retaining the staging database, and checks that the environment fence fails closed.
7. Tests authentication, active and inactive identities, role-based authorization, calculated sen/hour values, zero hours, summaries, idempotency, duplicate dates, optimistic/concurrent updates, soft deletion, SQL constraints, and inaccessible internal files.
8. Stops the local servers and removes the temporary runtime copy. The uniquely named local D1 emulator state is retained under `.wrangler/` for inspection and excluded from Git.

HTTP requests to `http://127.0.0.1` are used for all runtime checks. The suite does not contact Cloudflare Access or any external JWKS endpoint. It does not claim to verify a deployed account, remote Access JWKS, production bindings, or hostname policies.

The runner's Wrangler flags are intentionally explicit:

- D1 migration and execute commands use `--local` so they cannot target a remote database. `--persist-to` selects a unique ignored local-state directory. `--config wrangler.toml` loads the generated fictional D1 definition, and `--force` skips only the local migration confirmation prompt.
- The staging-marker SQL uses `--command`; the fictional seed uses `--file` with the checked-in fixture. The constraint test uses a deliberately invalid local `--command` and requires SQLite to reject it.
- Pages Dev binds to `127.0.0.1` using `--ip`, selects an available `--port`, and sets `--compatibility-date` explicitly. `--d1 EARNINGS_DB=<fictional UUID>` attaches the same local D1 ID used by migration commands. Pages Dev receives `APP_ENVIRONMENT`, `ACCESS_TEAM_DOMAIN`, and `ACCESS_AUD` as explicit `--binding` values; the second process overrides only `APP_ENVIRONMENT` to `production` to test the database environment fence.
- Pages Dev is a local command; it has no `--remote` option in this runner. The local Pages binding and local D1 emulator share the unique state directory.

## Ignored local files

The root `.gitignore` excludes `node_modules/`, `.wrangler/`, `.dev.vars`, `.env` files, and common local SQLite/database files. This keeps local runtime state and secrets out of commits. Never put real Access credentials or signing keys in the checked-in local config or fictional fixtures.
