import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const v2Root = path.join(repoRoot, "v2");
const wranglerCli = path.join(v2Root, "node_modules", "wrangler", "bin", "wrangler.js");
const databaseName = "grab-earnings-v2-local-only";
const audience = "fictional-v2-local-audience";
const issuer = "https://team.cloudflareaccess.com";
const runtimeState = path.join(v2Root, ".wrangler", `phase2-local-d1-${randomUUID()}`);
let runtimeRoot;
const pagesServers = [];
let failures = 0;
const pageServerOutput = [];

function log(message) {
  console.log(message);
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function wrangler(args, { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, [wranglerCli, ...args], {
    cwd: runtimeRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      CI: "1",
      CLOUDFLARE_SEND_METRICS: "false",
      WRANGLER_SEND_METRICS: "false",
    },
    windowsHide: true,
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`Wrangler failed (${result.status}): ${args.join(" ")}\n${output}`);
  }
  return { status: result.status, output };
}

function createSignedToken(privateKey, email, claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({
    alg: "RS256",
    kid: "fictional-local-runtime-key",
    typ: "JWT",
  })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: issuer,
    aud: [audience],
    email,
    exp: now + 300,
    nbf: now - 1,
    ...claims,
  })).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

async function startPages(port, environment = "staging") {
  const wranglerArgs = [
    "pages",
    "dev",
    "./public",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--compatibility-date",
    "2026-12-01",
    "--persist-to",
    runtimeState,
    "--show-interactive-dev-session",
    "false",
    "--d1",
    "EARNINGS_DB=00000000-0000-4000-8000-000000000025",
    "--binding",
    "ACCESS_TEAM_DOMAIN=https://team.cloudflareaccess.com",
    "--binding",
    `ACCESS_AUD=${audience}`,
  ];
  wranglerArgs.push("--binding", `APP_ENVIRONMENT=${environment}`);
  const child = spawn(process.execPath, [wranglerCli, ...wranglerArgs], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      CI: "1",
      CLOUDFLARE_SEND_METRICS: "false",
      WRANGLER_SEND_METRICS: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });
  child.stdout.on("data", (chunk) => { pageServerOutput.push(chunk.toString()); });
  child.stderr.on("data", (chunk) => { pageServerOutput.push(chunk.toString()); });
  child.on("error", (error) => { output += `\n${error.message}`; });
  pagesServers.push(child);

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Wrangler Pages exited before becoming ready:\n${output}`);
    }
    try {
      const response = await fetch(url);
      if (response.status < 500) return url;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error(`Wrangler Pages did not become ready at ${url}:\n${output}`);
}

async function stopPages() {
  for (const child of pagesServers.splice(0)) {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
  }
}

async function check(name, run) {
  try {
    await run();
    log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    log(`FAIL ${name}: ${error.message}`);
  }
}

async function api(base, pathname, { token, method = "GET", body, key } = {}) {
  const headers = new Headers();
  if (token) headers.set("Cf-Access-Jwt-Assertion", token);
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    headers.set("Origin", base);
  }
  if (key) headers.set("Idempotency-Key", key);
  const response = await fetch(new URL(pathname, base), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {}
  return { response, payload, text };
}

function newEntry(date, overrides = {}) {
  return {
    work_date: date,
    gross_sen: 50000,
    hours_hundredths: 1000,
    petrol_sen: 5000,
    rental_sen: 10000,
    other_sen: 1700,
    ...overrides,
  };
}

async function configureRuntime(publicJwk) {
  const functionsSource = path.join(v2Root, "functions");
  const publicSource = path.join(v2Root, "public");
  const localConfig = await readFile(path.join(v2Root, "wrangler.local.toml"), "utf8");
  await mkdir(path.join(v2Root, ".wrangler"), { recursive: true });
  runtimeRoot = await mkdtemp(path.join(v2Root, ".wrangler", "phase2-runtime-"));
  await mkdir(path.join(runtimeRoot, "functions"), { recursive: true });
  await cp(functionsSource, path.join(runtimeRoot, "functions"), { recursive: true });
  await cp(publicSource, path.join(runtimeRoot, "public"), { recursive: true });

  const config = localConfig.replace(
    'migrations_dir = "../migrations"',
    'migrations_dir = "../../../migrations"',
  );
  assert.notEqual(config, localConfig, "local config must include the expected migrations directory");
  await writeFile(path.join(runtimeRoot, "wrangler.toml"), config);

  const authPath = path.join(runtimeRoot, "functions", "_lib", "auth.js");
  const authSource = await readFile(authPath, "utf8");
  const localConfigFunction = `export function validateAccessConfiguration(_teamDomain, configuredAudience) {
  if (configuredAudience !== "${audience}") {
    throw new AuthenticationUnavailableError("The local test audience is not configured.");
  }
  return {
    issuer: "${issuer}",
    audience: configuredAudience,
    jwksUrl: "local://fictional-jwks",
  };
}`;
  const withLocalConfig = authSource.replace(
    /export function validateAccessConfiguration\(teamDomain, audience\) \{[\s\S]*?\n\}/,
    localConfigFunction,
  );
  assert.notEqual(withLocalConfig, authSource, "the copied auth module must receive local-only auth configuration");

  const localJwkResolver = `const LOCAL_TEST_JWK = ${JSON.stringify(publicJwk)};

async function loadJwks(jwksUrl) {
  if (jwksUrl !== "local://fictional-jwks") {
    throw new AuthenticationUnavailableError("Unexpected local key source.");
  }
  return { keys: [LOCAL_TEST_JWK] };
}`;
  const replaced = withLocalConfig.replace(
    /async function loadJwks\(jwksUrl, forceRefresh = false\) \{[\s\S]*?\n\}/,
    localJwkResolver,
  );
  assert.notEqual(replaced, withLocalConfig, "the copied auth module must resolve only the generated local public key");
  assert.equal((replaced.match(/async function loadJwks\(/g) || []).length, 1);
  assert(publicJwk.kid === "fictional-local-runtime-key");
  await writeFile(authPath, replaced);
}

async function prepareD1() {
  const persistArgs = ["--local", "--persist-to", runtimeState, "--config", "wrangler.toml"];
  log("Applying migrations to Wrangler's local D1 emulator...");
  log(wrangler([
    "d1", "migrations", "apply", databaseName,
    ...persistArgs,
    "--force",
  ]).output);
  log("Marking the local database as staging and inserting fictional records...");
  log(wrangler([
    "d1", "execute", databaseName,
    ...persistArgs,
    "--command",
    "UPDATE app_environment SET environment_name = 'staging', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE environment_key = 'deployment';",
  ]).output);
  log(wrangler([
    "d1", "execute", databaseName,
    ...persistArgs,
    "--file", path.join(repoRoot, "tests", "fixtures", "d1_fictional_seed.sql"),
  ]).output);
}

async function runTests(base, productionMarkerBase, tokenFor) {
  const driver = tokenFor("driver@example.invalid");
  const observer = tokenFor("observer@example.invalid");
  const inactive = tokenFor("inactive@example.invalid");
  const unknown = tokenFor("unknown@example.invalid");

  await check("Unauthenticated API requests are rejected", async () => {
    const me = await api(base, "/api/me");
    const entries = await api(base, "/api/entries");
    assert.equal(me.response.status, 401, JSON.stringify(me.payload));
    assert.equal(entries.response.status, 401, JSON.stringify(entries.payload));
    assert.equal(me.response.headers.get("cache-control"), "no-store, private");
  });

  await check("Malformed and invalidly signed tokens are rejected", async () => {
    const malformed = await api(base, "/api/me", { token: "not-a-token" });
    assert.equal(malformed.response.status, 401);
    const parts = driver.split(".");
    parts[1] = `${parts[1][0] === "A" ? "B" : "A"}${parts[1].slice(1)}`;
    const tampered = parts.join(".");
    const invalidSignature = await api(base, "/api/me", { token: tampered });
    assert.equal(invalidSignature.response.status, 401);
    const expired = await api(base, "/api/me", {
      token: tokenFor("driver@example.invalid", { exp: Math.floor(Date.now() / 1000) - 120 }),
    });
    assert.equal(expired.response.status, 401);
    const wrongAudience = await api(base, "/api/me", {
      token: tokenFor("driver@example.invalid", { aud: ["other-audience"] }),
    });
    assert.equal(wrongAudience.response.status, 401);
  });

  await check("Driver identity is verified without exposing email", async () => {
    const result = await api(base, "/api/me", { token: driver });
    assert.equal(result.response.status, 200, JSON.stringify(result.payload));
    assert.equal(result.payload.user_id, "test-driver");
    assert.equal(result.payload.role, "driver");
    assert.equal(Object.hasOwn(result.payload, "email"), false);
  });

  await check("Unknown and inactive identities are forbidden", async () => {
    assert.equal((await api(base, "/api/me", { token: unknown })).response.status, 403);
    assert.equal((await api(base, "/api/me", { token: inactive })).response.status, 403);
  });

  await check("Observer can read but cannot write", async () => {
    assert.equal((await api(base, "/api/entries", { token: observer })).response.status, 200);
    const denied = await api(base, "/api/entries", {
      token: observer,
      method: "POST",
      body: newEntry("2026-12-04"),
      key: randomUUID(),
    });
    assert.equal(denied.response.status, 403, JSON.stringify(denied.payload));
  });

  const createKey = randomUUID();
  const created = await api(base, "/api/entries", {
    token: driver,
    method: "POST",
    body: newEntry("2026-12-03"),
    key: createKey,
  });
  await check("Driver create uses real D1 and calculates financial fields", async () => {
    assert.equal(created.response.status, 201, JSON.stringify(created.payload));
    assert.equal(created.payload.entry.net_sen, 33300);
    assert.equal(created.payload.entry.net_per_hour_rm, 33.3);
    assert.equal(created.payload.entry.revision, 1);
    assert.equal(created.payload.replayed, false);
    assert.equal(created.response.headers.get("cache-control"), "no-store, private");
  });

  await check("Idempotent retries replay; duplicates and key reuse conflict", async () => {
    const replay = await api(base, "/api/entries", {
      token: driver,
      method: "POST",
      body: newEntry("2026-12-03"),
      key: createKey,
    });
    assert.equal(replay.response.status, 200, JSON.stringify(replay.payload));
    assert.equal(replay.payload.replayed, true);
    assert.equal(replay.payload.entry.entry_id, created.payload.entry.entry_id);

    const duplicate = await api(base, "/api/entries", {
      token: driver,
      method: "POST",
      body: newEntry("2026-12-03"),
      key: randomUUID(),
    });
    assert.equal(duplicate.response.status, 409);

    const reused = await api(base, "/api/entries", {
      token: driver,
      method: "POST",
      body: newEntry("2026-12-04"),
      key: createKey,
    });
    assert.equal(reused.response.status, 409);
  });

  await check("Zero-hour records and weighted summaries use D1 values", async () => {
    const entries = await api(base, "/api/entries?from=2026-12-02&to=2026-12-03", { token: driver });
    const zeroHours = entries.payload.entries.find((item) => item.work_date === "2026-12-02");
    assert.equal(zeroHours.net_sen, 10000);
    assert.equal(zeroHours.net_per_hour_rm, null);
    const summary = await api(base, "/api/summaries?period=month&date=2026-12-03", { token: driver });
    assert.equal(summary.response.status, 200);
    assert.equal(summary.payload.entry_count, 3);
    assert.equal(summary.payload.net_sen, 76600);
    assert.equal(summary.payload.total_hours, 20);
    assert.equal(summary.payload.weighted_net_per_hour_rm, 38.3);
  });

  await check("Optimistic updates allow one concurrent writer and reject stale revisions", async () => {
    const update = await api(base, "/api/entries/2026-12-03", {
      token: driver,
      method: "PUT",
      body: newEntry("2026-12-03", {
        gross_sen: 60000,
        hours_hundredths: 1200,
        petrol_sen: 6000,
        rental_sen: 7000,
        other_sen: 2000,
        expected_revision: 1,
      }),
      key: randomUUID(),
    });
    assert.equal(update.response.status, 200, JSON.stringify(update.payload));
    assert.equal(update.payload.entry.net_sen, 45000);
    assert.equal(update.payload.entry.net_per_hour_rm, 37.5);
    assert.equal(update.payload.entry.revision, 2);

    const concurrent = await Promise.all([
      api(base, "/api/entries/2026-12-03", {
        token: driver,
        method: "PUT",
        body: newEntry("2026-12-03", { gross_sen: 61000, expected_revision: 2 }),
        key: randomUUID(),
      }),
      api(base, "/api/entries/2026-12-03", {
        token: driver,
        method: "PUT",
        body: newEntry("2026-12-03", { gross_sen: 62000, expected_revision: 2 }),
        key: randomUUID(),
      }),
    ]);
    assert.deepEqual(concurrent.map((item) => item.response.status).sort(), [200, 409]);

    const current = await api(base, "/api/entries?from=2026-12-03&to=2026-12-03", { token: driver });
    assert.equal(current.payload.entries[0].revision, 3);
    const stale = await api(base, "/api/entries/2026-12-03", {
      token: driver,
      method: "PUT",
      body: newEntry("2026-12-03", { expected_revision: 1 }),
      key: randomUUID(),
    });
    assert.equal(stale.response.status, 409);
  });

  await check("Defaults reflect the latest prior active D1 entry", async () => {
    const currentEntry = await api(base, "/api/entries?from=2026-12-03&to=2026-12-03", { token: driver });
    const defaults = await api(base, "/api/defaults", { token: observer });
    assert.equal(defaults.response.status, 200);
    assert.equal(defaults.payload.based_on_previous_entry, true);
    assert.equal(defaults.payload.defaults.petrol_sen, currentEntry.payload.entries[0].petrol_sen);
    assert.equal(defaults.payload.defaults.rental_sen, currentEntry.payload.entries[0].rental_sen);
    assert.equal(defaults.payload.defaults.other_sen, currentEntry.payload.entries[0].other_sen);
  });

  await check("Soft delete is idempotent and releases the active-date constraint", async () => {
    const removeKey = randomUUID();
    const removed = await api(base, "/api/entries/2026-12-03", {
      token: driver,
      method: "DELETE",
      body: { expected_revision: 3 },
      key: removeKey,
    });
    assert.equal(removed.response.status, 200, JSON.stringify(removed.payload));
    assert.equal(removed.payload.entry.revision, 4);
    const replay = await api(base, "/api/entries/2026-12-03", {
      token: driver,
      method: "DELETE",
      body: { expected_revision: 3 },
      key: removeKey,
    });
    assert.equal(replay.response.status, 200);
    assert.equal(replay.payload.replayed, true);
    const replacement = await api(base, "/api/entries", {
      token: driver,
      method: "POST",
      body: newEntry("2026-12-03"),
      key: randomUUID(),
    });
    assert.equal(replacement.response.status, 201);
  });

  await check("D1 rejects records that violate SQL-level constraints", async () => {
    const result = wrangler([
      "d1", "execute", databaseName,
      "--local",
      "--persist-to", runtimeState,
      "--config", "wrangler.toml",
      "--command",
      "INSERT INTO daily_entries (entry_id, work_date, gross_sen, hours_hundredths, petrol_sen, rental_sen, other_sen, created_by_user_id, updated_by_user_id) VALUES ('constraint-probe', '2026-12-06', 1, 2401, 0, 0, 0, 'test-driver', 'test-driver');",
    ], { allowFailure: true });
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /CHECK constraint failed/i);
  });

  await check("A production marker cannot use the local staging database", async () => {
    const result = await api(productionMarkerBase, "/api/me", { token: driver });
    assert.equal(result.response.status, 503);
    assert.equal(result.payload.error.code, "service_unavailable");
  });

  await check("Pages serves the V2 frontend and its same-origin assets", async () => {
    const page = await fetch(base);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /src="\.\/app\.mjs"/);
    assert.match(html, /href="\.\/style\.css"/);
    const script = await fetch(new URL("/app.mjs", base));
    const scriptText = await script.text();
    assert.equal(script.status, 200);
    assert.match(scriptText, /\/api\/me/);
    const stylesheet = await fetch(new URL("/style.css", base));
    assert.equal(stylesheet.status, 200);
    assert.match(await stylesheet.text(), /\.metric-grid/);
  });

  await check("Internal sources and fixtures are not public assets", async () => {
    const publicIndex = await readFile(path.join(v2Root, "public", "index.html"), "utf8");
    for (const pathname of [
      "/functions/api/me.js",
      "/functions/_lib/auth.js",
      "/migrations/0001_initial_d1_schema.sql",
      "/tests/fixtures/d1_fictional_seed.sql",
      "/package.json",
      "/wrangler.local.toml",
    ]) {
      const response = await fetch(new URL(pathname, base));
      assert.equal(await response.text(), publicIndex, `${pathname} did not return only the public fallback`);
    }
  });
}

async function main() {
  assert.equal(await readFile(path.join(v2Root, "package.json"), "utf8").then((value) => JSON.parse(value).devDependencies.wrangler), "4.171.0");
  assert.equal((await readFile(path.join(v2Root, "wrangler.local.toml"), "utf8")).includes("00000000-0000-4000-8000-000000000025"), true);

  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { format: "jwk" },
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
  });
  publicKey.kid = "fictional-local-runtime-key";
  publicKey.alg = "RS256";
  publicKey.use = "sig";

  await configureRuntime(publicKey);
  await prepareD1();

  const mainPort = await unusedPort();
  const isolationPort = await unusedPort();
  const base = await startPages(mainPort);
  const productionMarkerBase = await startPages(isolationPort, "production");

  const tokenFor = (email, claims) => createSignedToken(privateKey, email, claims);
  await runTests(base, productionMarkerBase, tokenFor);

  if (failures) {
    throw new Error(`${failures} runtime integration test(s) failed.\n${pageServerOutput.join("")}`);
  }
  log(`Local integration tests passed. D1 emulator state: ${runtimeState}`);
}

try {
  await main();
} finally {
  await stopPages();
  if (runtimeRoot) await rm(runtimeRoot, { recursive: true, force: true });
}
