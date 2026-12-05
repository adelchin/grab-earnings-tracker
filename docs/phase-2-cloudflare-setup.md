# Phase 2: Manual Cloudflare setup guide

This is a future operator checklist only. No Cloudflare resources, DNS records, policies, databases, or deployments were created for Phase 2. Follow it only after approving cloud setup. Do not edit the existing V1 Pages project.

## Before creating resources

1. In GitHub, verify `feature/shared-earnings` is still the development branch and the repository is private.
2. Ask the account administrator to inspect V1's Cloudflare Pages project: repository, production branch, root directory, output directory, custom domains, preview settings, and Access coverage. The local repository cannot confirm those account settings.
3. If V1 production or preview deploys from `feature/shared-earnings`, stop. Do not push this branch until V1 is isolated by an independently approved change.
4. Confirm the Cloudflare account is on the intended free plans and that Workers, Pages Functions, D1, and Access Email One-Time PIN are available without upgrading. Do not accept a paid-plan prompt.
5. Decide the V2 hostnames. `grab.chin-advisory.com` is a candidate, not configured or confirmed. Use a separate staging hostname and keep the default Pages hostname protected too.
6. Do not create the future `v2-production` branch until the V2 acceptance/release process is approved. The intended control is a reviewed promotion into a protected production branch; do not use V1's production branch for V2.

## Create the V2 Pages project

1. In the Cloudflare dashboard, open **Workers & Pages** and create a new Pages project connected to the existing private GitHub repository. Give it a distinct V2 name. Do not select or edit the existing V1 project.
2. Configure the repository project root as `v2`. Set **Build command** to blank and **Build output directory** to `public`. This project publishes only `v2/public/`; Functions are discovered from `v2/functions/`. Migrations, docs, test fixtures, and test files remain outside this root and static output.
3. Select `feature/shared-earnings` only for development previews. Set the project's eventual production branch to the separately protected V2 production branch when it exists; do not designate V1's production branch.
4. Leave preview and production deployments disabled until the Access applications and matching D1 bindings are ready. A preview Pages URL is not private merely because it is obscure.
5. Verify the dashboard shows project root `v2`, output `public`, and no unexpected build command before the first deployment.

## Protect every hostname with Cloudflare Access

1. In **Zero Trust** → **Access** → **Applications**, create a self-hosted application for each V2 hostname pattern: the chosen production custom hostname, staging custom hostname, the V2 `pages.dev` hostname, and all preview/branch deployment hostnames.
2. Add an allow policy limited to the two approved identities. Use Access Email One-Time PIN or an approved identity provider. Do not add a public/bypass rule, `Everyone`, or anonymous access.
3. Ensure wildcard coverage includes generated preview hostnames and that direct requests to alternative Pages hostnames are also behind Access. Test each hostname, not only the custom domain.
4. Use a separate Access application/AUD for staging and production where practical. Record each AUD in the matching Pages environment only; do not commit actual user emails or credentials.
5. Keep application roles independent of Access policy: the verified email must also have an active `app_users` row. Access admission alone does not grant Driver write access.
6. Verify unauthenticated browser and direct HTTP requests to each hostname are denied by Access. Then verify an admitted Access identity without an active app role receives an API `403`.

Cloudflare Access is the outer identity gate. Pages Functions independently verify the Access-signed JWT and map the verified email to the database role. Do not treat Access's presence or a frontend role switch as backend authorization.

## Create isolated D1 databases and apply migrations

Do this only after resource setup is separately approved. Use separate database names `grab-earnings-v2-staging` and `grab-earnings-v2-production`; never reuse a V1 database.

1. In **Workers & Pages** → **D1 SQL database**, create the staging database. Confirm account and database name before copying its database ID into the approved, V2-only Wrangler configuration. Do not put an API token in the repository.
2. Apply `migrations/0001_initial_d1_schema.sql` and `migrations/0002_environment_fence.sql` using the versioned Wrangler D1 migrations workflow. Use the actual staging database name/ID and remote migration mode. Review the command target before confirming. Do not execute SQL against production during staging setup.
3. Verify `app_environment` contains its default `unconfigured` marker, then explicitly set the staging database marker:

   ```sql
   UPDATE app_environment
   SET environment_name = 'staging',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE environment_key = 'deployment';
   ```

4. Optionally insert only fictional rows from `tests/fixtures/d1_fictional_seed.sql` in the staging database. Never seed the production database with the fixture or real data through a checked-in file.
5. Create production D1 only after V2 passes acceptance and production release is explicitly approved. Apply the same migration history to that named database and set its marker to `production`.
6. Verify database names and IDs side-by-side before configuring bindings. The environment marker is a tripwire and cannot detect an operator binding the wrong database and also setting its marker to the expected value.

## Configure Pages runtime variables and bindings

For the V2 Pages project only, open **Settings** → **Bindings** and add a D1 database binding named `EARNINGS_DB`.

1. In the **Preview** environment, bind only `grab-earnings-v2-staging`.
2. In **Production**, bind only `grab-earnings-v2-production` after release approval.
3. In **Settings** → **Variables and Secrets**, add the runtime variable `APP_ENVIRONMENT=staging` for previews and `APP_ENVIRONMENT=production` for production.
4. Add `ACCESS_TEAM_DOMAIN` as the HTTPS origin of the approved Cloudflare Zero Trust team, and `ACCESS_AUD` as the AUD for that environment's Access application. Do not use the test harness audience.
5. Do not add `FAKE_AUTH`, bypass tokens, shared passwords, or a mock-JWKS URL. No such runtime option exists in this code.
6. Redeploy after bindings or variables change. They take effect for the next deployment.
7. Check that the selected binding and marker agree for each deployment before sending any API request. A missing database or Access setting deliberately returns `503`.

## Populate identities and role assignments

1. In each database, use the D1 dashboard console or a reviewed one-off admin procedure to insert the two approved email identities into `app_users`.
2. Assign exactly one `driver` and one `observer` initially, and set `is_active=1`. Restrict console access to the account administrator.
3. Use the actual email addresses only in the Cloudflare dashboard and database console, never in the Git repository, tests, SQL fixtures, screenshots, or issue text.
4. Disable a user by setting `is_active=0`; do not share one login between people. Role changes must be made server-side in D1.
5. Verify `/api/me` reports only an opaque user ID and role; it must not return the email address.

## Staging acceptance and release gates

1. Deploy a V2 preview only after Access, staging D1, `APP_ENVIRONMENT`, the matching marker, and the staging AUD are all configured.
2. Run the local schema and browser API suites first. Then run the authorized staging tests against the actual Pages Functions and D1 runtime.
3. Test every Pages and custom hostname, including branch previews, while signed out; all must deny access. Verify direct `/api/*` requests without a JWT return `401`, and with an unknown/inactive role return `403`.
4. Verify Driver CRUD, Observer read-only behavior, duplicate-day conflict, same-key retry, stale revision, zero hours, summaries, defaults, database errors, and correct no-store headers.
5. Create no real financial records until the complete staging acceptance review succeeds and the user explicitly approves production setup.
6. Promote only a reviewed and tested commit into the protected V2 production branch. Confirm the production D1 binding, marker, Access audience, hostnames, and account plan before enabling production.

Pages Functions count against Workers request limits, and D1 has free-tier row/storage quotas. Monitor Cloudflare usage and stop before accepting a paid upgrade. Current links and quota notes are in [Phase 2: Secure REST API and identity](phase-2-api-and-identity.md).
