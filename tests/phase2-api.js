import { onRequest as middleware } from "../v2/functions/api/_middleware.js";
import { onRequest as me } from "../v2/functions/api/me.js";
import { onRequest as entries } from "../v2/functions/api/entries/index.js";
import { onRequest as entry } from "../v2/functions/api/entries/[date].js";
import { onRequest as summaries } from "../v2/functions/api/summaries.js";
import { onRequest as defaults } from "../v2/functions/api/defaults.js";
import { businessDate, summaryWindow } from "../v2/functions/_lib/business-time.js";
import { calculateHourlyRate, validateEntryInput } from "../v2/functions/_lib/validation.js";

const output = document.querySelector("#results");
const summary = document.querySelector("#summary");
const originalFetch = globalThis.fetch;
const fixture = { keyPair: null, publicJwk: null };
let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  assert(actual === expected, `${message}: expected ${expected}, got ${actual}`);
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function encodeJson(value) {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function makeToken(email = "driver@example.invalid", overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJson({ alg: "RS256", kid: fixture.publicJwk.kid, typ: "JWT" });
  const payload = encodeJson({
    iss: "https://team.cloudflareaccess.com",
    aud: ["fictional-v2-audience"],
    email,
    exp: now + 300,
    nbf: now - 1,
    ...overrides,
  });
  const signingInput = new TextEncoder().encode(`${header}.${payload}`);
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    fixture.keyPair.privateKey,
    signingInput,
  ));
  return `${header}.${payload}.${encodeBase64Url(signature)}`;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

class FakeD1 {
  constructor() {
    this.environment = "staging";
    this.fail = false;
    this.users = new Map([
      ["driver@example.invalid", { user_id: "driver-test", role: "driver", is_active: 1 }],
      ["observer@example.invalid", { user_id: "observer-test", role: "observer", is_active: 1 }],
      ["inactive@example.invalid", { user_id: "inactive-test", role: "driver", is_active: 0 }],
    ]);
    this.entries = new Map();
    this.events = new Map();
  }

  prepare(sql) {
    return {
      bind: (...values) => ({
        sql,
        values,
        first: () => this.first(sql, values),
        all: () => this.all(sql, values),
      }),
    };
  }

  checkFailure() {
    if (this.fail) throw new Error("fictional database failure");
  }

  activeRows() {
    return [...this.entries.values()]
      .filter((row) => row.deleted_at == null)
      .map((row) => ({
        ...row,
        net_sen: row.gross_sen - row.petrol_sen - row.rental_sen - row.other_sen,
        net_per_hour_rm: calculateHourlyRate(
          row.gross_sen - row.petrol_sen - row.rental_sen - row.other_sen,
          row.hours_hundredths,
        ),
      }));
  }

  async first(sql, values) {
    this.checkFailure();
    const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
    if (query.includes("from app_environment")) {
      return { environment_name: this.environment };
    }
    if (query.includes("from app_users")) {
      const user = this.users.get(String(values[0]).toLowerCase());
      return user?.is_active ? { user_id: user.user_id, role: user.role } : null;
    }
    if (query.includes("from entry_events")) {
      const event = this.events.get(values[0]);
      return event ? {
        request_hash: event.request_hash,
        actor_user_id: event.actor_user_id,
        snapshot_json: event.snapshot_json,
      } : null;
    }

    const active = this.activeRows();
    if (query.includes("count(*) as entry_count")) {
      const selected = active.filter((row) => row.work_date >= values[0] && row.work_date < values[1]);
      return {
        entry_count: selected.length,
        net_sen: selected.reduce((total, row) => total + row.net_sen, 0),
        hours_hundredths: selected.reduce((total, row) => total + row.hours_hundredths, 0),
      };
    }
    if (query.includes("where work_date = ?")) {
      return clone(active.find((row) => row.work_date === values[0]) || null);
    }
    if (query.includes("where work_date < ?")) {
      const row = active
        .filter((item) => item.work_date < values[0])
        .sort((left, right) => right.work_date.localeCompare(left.work_date))[0];
      return row
        ? { petrol_sen: row.petrol_sen, rental_sen: row.rental_sen, other_sen: row.other_sen }
        : null;
    }
    throw new Error(`Unsupported fake first query: ${query}`);
  }

  async all(sql, values) {
    this.checkFailure();
    const query = sql.replace(/\s+/g, " ").trim().toLowerCase();
    if (!query.includes("from active_daily_earnings")) throw new Error(`Unsupported fake all query: ${query}`);
    let rows = this.activeRows();
    if (query.includes("work_date >= ?")) {
      rows = rows.filter((row) => row.work_date >= values[0] && row.work_date <= values[1]);
    }
    return { results: clone(rows.sort((left, right) => right.work_date.localeCompare(left.work_date))) };
  }

  async batch(statements) {
    this.checkFailure();
    if (this.failBatch) throw new Error("fictional batch failure");
    const entriesBefore = clone([...this.entries.entries()]);
    const eventsBefore = clone([...this.events.entries()]);
    let lastChanges = 0;
    const results = [];
    try {
      for (const statement of statements) {
        const query = statement.sql.replace(/\s+/g, " ").trim().toLowerCase();
        const values = statement.values;
        if (query.startsWith("insert into daily_entries")) {
          const dateExists = [...this.entries.values()].some(
            (row) => row.work_date === values[1] && row.deleted_at == null,
          );
          if (dateExists) {
            lastChanges = 0;
          } else {
            this.entries.set(values[0], {
              entry_id: values[0],
              work_date: values[1],
              gross_sen: values[2],
              hours_hundredths: values[3],
              petrol_sen: values[4],
              rental_sen: values[5],
              other_sen: values[6],
              revision: 1,
              created_by_user_id: values[7],
              updated_by_user_id: values[8],
              created_at: values[9],
              updated_at: values[10],
              deleted_at: null,
            });
            lastChanges = 1;
          }
        } else if (query.startsWith("update daily_entries")) {
          const isDelete = query.includes("set deleted_at");
          const date = isDelete ? values[4] : values[7];
          const expected = isDelete ? values[5] : values[8];
          const row = [...this.entries.values()].find(
            (item) => item.work_date === date && item.deleted_at == null && item.revision === expected,
          );
          if (!row) {
            lastChanges = 0;
          } else {
            if (isDelete) {
              row.deleted_at = values[0];
              row.deleted_by_user_id = values[1];
              row.updated_by_user_id = values[2];
              row.updated_at = values[3];
            } else {
              row.gross_sen = values[0];
              row.hours_hundredths = values[1];
              row.petrol_sen = values[2];
              row.rental_sen = values[3];
              row.other_sen = values[4];
              row.updated_by_user_id = values[5];
              row.updated_at = values[6];
            }
            row.revision += 1;
            lastChanges = 1;
          }
        } else if (query.startsWith("insert into entry_events")) {
          if (lastChanges !== 1) {
            lastChanges = 0;
          } else {
            const isCreate = query.includes("where entry_id = ?");
            const [eventId, requestId, requestHash, actorUserId, action, snapshotJson, occurredAt] = values;
            const target = isCreate
              ? this.entries.get(values[7])
              : [...this.entries.values()].find((item) => item.work_date === values[7]);
            if (!target || target.revision !== values[8] || this.events.has(requestId)) {
              lastChanges = 0;
            } else {
              this.events.set(requestId, {
                event_id: eventId,
                request_id: requestId,
                request_hash: requestHash,
                actor_user_id: actorUserId,
                action,
                snapshot_json: snapshotJson,
                occurred_at: occurredAt,
                entry_id: target.entry_id,
                revision: target.revision,
              });
              lastChanges = 1;
            }
          }
        } else {
          throw new Error(`Unsupported fake batch query: ${query}`);
        }
        results.push({ meta: { changes: lastChanges } });
      }
    } catch (error) {
      this.entries = new Map(entriesBefore);
      this.events = new Map(eventsBefore);
      throw error;
    }
    return results;
  }
}

async function invoke(handler, url, {
  method = "GET",
  role = "driver",
  token,
  body,
  idempotencyKey,
  db = new FakeD1(),
  environment = "staging",
  omitDb = false,
  omitAccessConfig = false,
  origin = "https://app.example.invalid",
  omitOrigin = false,
} = {}) {
  const email = role === "observer"
    ? "observer@example.invalid"
    : role === "inactive" ? "inactive@example.invalid" : "driver@example.invalid";
  const jwt = token === undefined ? await makeToken(email) : token;
  const headers = new Headers();
  if (jwt) headers.set("Cf-Access-Jwt-Assertion", jwt);
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    if (!omitOrigin) headers.set("Origin", origin);
  }
  if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
  const request = {
    url,
    method,
    headers,
    text: async () => body === undefined ? "" : JSON.stringify(body),
  };
  const env = {
    APP_ENVIRONMENT: environment,
    ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
    ACCESS_AUD: "fictional-v2-audience",
    EARNINGS_DB: db,
  };
  if (omitDb) delete env.EARNINGS_DB;
  if (omitAccessConfig) delete env.ACCESS_TEAM_DOMAIN;
  const context = {
    request,
    env,
    params: { date: new URL(url).pathname.split("/").pop() },
    data: {},
  };
  context.next = () => handler(context);
  return { response: await middleware(context), db };
}

function entryBody(date, overrides = {}) {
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

function uuid(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

async function test(name, fn) {
  const item = document.createElement("li");
  try {
    await fn();
    item.className = "pass";
    item.textContent = `PASS — ${name}`;
    passed += 1;
  } catch (error) {
    item.className = "fail";
    item.textContent = `FAIL — ${name}: ${error.stack || error.message}`;
    failed += 1;
  }
  output.append(item);
}

async function run() {
  fixture.keyPair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  fixture.publicJwk = await crypto.subtle.exportKey("jwk", fixture.keyPair.publicKey);
  fixture.publicJwk.kid = "fictional-test-key";
  fixture.publicJwk.alg = "RS256";
  fixture.publicJwk.use = "sig";
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/cdn-cgi/access/certs")) {
      return Response.json({ keys: [fixture.publicJwk] }, { headers: { "Cache-Control": "no-store" } });
    }
    return originalFetch(input, init);
  };

  await test("Driver can read and create an entry; private responses are not cached", async () => {
    const db = new FakeD1();
    const create = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(1),
      db,
    });
    equal(create.response.status, 201, "create status");
    const payload = await create.response.json();
    equal(payload.entry.net_sen, 33300, "net earnings");
    equal(create.response.headers.get("Cache-Control"), "no-store, private", "cache policy");
    const list = await invoke(entries, "https://app.example.invalid/api/entries", { db });
    equal((await list.response.json()).entries.length, 1, "list count");
  });

  await test("Observer can read but cannot create or modify records", async () => {
    const denied = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      role: "observer",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(2),
    });
    equal(denied.response.status, 403, "observer create status");
    const updateDenied = await invoke(entry, "https://app.example.invalid/api/entries/2026-03-02", {
      method: "PUT",
      role: "observer",
      body: entryBody("2026-03-02", { expected_revision: 1 }),
      idempotencyKey: uuid(20),
    });
    equal(updateDenied.response.status, 403, "observer update status");
    const deleteDenied = await invoke(entry, "https://app.example.invalid/api/entries/2026-03-02", {
      method: "DELETE",
      role: "observer",
      body: { expected_revision: 1 },
      idempotencyKey: uuid(21),
    });
    equal(deleteDenied.response.status, 403, "observer delete status");
    const read = await invoke(summaries, "https://app.example.invalid/api/summaries?period=week&date=2026-03-02", {
      role: "observer",
    });
    equal(read.response.status, 200, "observer summary status");
  });

  await test("Rejects missing, invalid, expired, wrong-audience, and tampered Access tokens", async () => {
    const missing = await invoke(me, "https://app.example.invalid/api/me", { token: null });
    equal(missing.response.status, 401, "missing token");
    const invalid = await invoke(me, "https://app.example.invalid/api/me", { token: "not-a-jwt" });
    equal(invalid.response.status, 401, "invalid token");
    const expiredToken = await makeToken("driver@example.invalid", { exp: Math.floor(Date.now() / 1000) - 120 });
    const expired = await invoke(me, "https://app.example.invalid/api/me", { token: expiredToken });
    equal(expired.response.status, 401, "expired token");
    const wrongAudience = await makeToken("driver@example.invalid", { aud: ["other-audience"] });
    const wrongAud = await invoke(me, "https://app.example.invalid/api/me", { token: wrongAudience });
    equal(wrongAud.response.status, 401, "wrong audience");
    const wrongIssuer = await makeToken("driver@example.invalid", { iss: "https://attacker.cloudflareaccess.com" });
    const wrongIss = await invoke(me, "https://app.example.invalid/api/me", { token: wrongIssuer });
    equal(wrongIss.response.status, 401, "wrong issuer");
    const notYetValidToken = await makeToken("driver@example.invalid", {
      nbf: Math.floor(Date.now() / 1000) + 600,
    });
    const notYetValid = await invoke(me, "https://app.example.invalid/api/me", { token: notYetValidToken });
    equal(notYetValid.response.status, 401, "not-yet-valid token");
    const valid = await makeToken();
    const parts = valid.split(".");
    parts[1] = `${parts[1][0] === "A" ? "B" : "A"}${parts[1].slice(1)}`;
    const tampered = await invoke(me, "https://app.example.invalid/api/me", { token: parts.join(".") });
    equal(tampered.response.status, 401, "tampered token");
  });

  await test("Rejects identities that are unknown or inactive in the server-side role map", async () => {
    const unknownToken = await makeToken("unknown@example.invalid");
    const unknown = await invoke(me, "https://app.example.invalid/api/me", { token: unknownToken });
    equal(unknown.response.status, 403, "unknown identity");
    const inactive = await invoke(me, "https://app.example.invalid/api/me", { role: "inactive" });
    equal(inactive.response.status, 403, "inactive identity");
  });

  await test("Rejects duplicate dates and replays identical idempotent creates", async () => {
    const db = new FakeD1();
    const first = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(3),
      db,
    });
    equal(first.response.status, 201, "first create");
    const replay = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(3),
      db,
    });
    equal(replay.response.status, 200, "idempotent retry");
    equal((await replay.response.json()).replayed, true, "replay flag");
    const reusedKey = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02", { gross_sen: 60000 }),
      idempotencyKey: uuid(3),
      db,
    });
    equal(reusedKey.response.status, 409, "idempotency key with changed request");
    const duplicate = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02", { gross_sen: 60000 }),
      idempotencyKey: uuid(4),
      db,
    });
    equal(duplicate.response.status, 409, "duplicate date");
    equal(db.entries.size, 1, "preserved single row");
  });

  await test("Uses optimistic revisions to reject stale concurrent updates and permits delete", async () => {
    const db = new FakeD1();
    await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(5),
      db,
    });
    const updatedBody = entryBody("2026-03-02", { gross_sen: 51000, expected_revision: 1 });
    const updated = await invoke(entry, "https://app.example.invalid/api/entries/2026-03-02", {
      method: "PUT",
      body: updatedBody,
      idempotencyKey: uuid(6),
      db,
    });
    equal(updated.response.status, 200, "first update");
    const stale = await invoke(entry, "https://app.example.invalid/api/entries/2026-03-02", {
      method: "PUT",
      body: entryBody("2026-03-02", { gross_sen: 52000, expected_revision: 1 }),
      idempotencyKey: uuid(7),
      db,
    });
    equal(stale.response.status, 409, "stale update");
    const removed = await invoke(entry, "https://app.example.invalid/api/entries/2026-03-02", {
      method: "DELETE",
      body: { expected_revision: 2 },
      idempotencyKey: uuid(8),
      db,
    });
    equal(removed.response.status, 200, "delete status");
    equal(db.activeRows().length, 0, "active row count after soft delete");
    equal(db.events.size, 3, "audit event count");
  });

  await test("Rejects invalid financial values but accepts zero hours safely", async () => {
    let rejected = false;
    try {
      validateEntryInput(entryBody("2026-03-02", { petrol_sen: -1 }));
    } catch {
      rejected = true;
    }
    assert(rejected, "negative amount should fail validation");
    const invalidRequest = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02", { petrol_sen: -1 }),
      idempotencyKey: uuid(22),
    });
    equal(invalidRequest.response.status, 400, "invalid API amount");
    const crossOrigin = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
      idempotencyKey: uuid(23),
      origin: "https://attacker.example.invalid",
    });
    equal(crossOrigin.response.status, 403, "cross-origin mutation");
    const noKey = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-02"),
    });
    equal(noKey.response.status, 400, "missing idempotency key");
    const result = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-03", { hours_hundredths: 0 }),
      idempotencyKey: uuid(9),
    });
    equal(result.response.status, 201, "zero-hour create");
    equal((await result.response.json()).entry.net_per_hour_rm, null, "zero-hour rate");
    equal(calculateHourlyRate(-247, 200), -1.24, "negative half-cent rounding");
    const negative = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-04", {
        gross_sen: 0,
        hours_hundredths: 200,
        petrol_sen: 247,
        rental_sen: 0,
        other_sen: 0,
      }),
      idempotencyKey: uuid(12),
    });
    equal((await negative.response.json()).entry.net_per_hour_rm, -1.24, "negative daily rate");
  });

  await test("Returns weighted period summaries, Kuala Lumpur week boundaries, and expense defaults", async () => {
    const db = new FakeD1();
    for (const [date, gross, hours] of [
      ["2026-03-02", 50000, 1000],
      ["2026-03-03", 20000, 500],
    ]) {
      await invoke(entries, "https://app.example.invalid/api/entries", {
        method: "POST",
        body: entryBody(date, { gross_sen: gross, hours_hundredths: hours }),
        idempotencyKey: uuid(date.endsWith("02") ? 10 : 11),
        db,
      });
    }
    const response = await invoke(
      summaries,
      "https://app.example.invalid/api/summaries?period=week&date=2026-03-03",
      { db },
    );
    const result = await response.response.json();
    equal(result.start, "2026-03-02", "Monday week start");
    equal(result.end_exclusive, "2026-03-09", "week end");
    equal(result.net_sen, 36600, "period net total");
    equal(result.weighted_net_per_hour_rm, 24.4, "weighted hourly rate");
    const defaultResponse = await invoke(defaults, "https://app.example.invalid/api/defaults", { db });
    equal(defaultResponse.response.status, 200, "defaults status");
    const defaultPayload = await defaultResponse.response.json();
    equal(defaultPayload.based_on_previous_entry, true, "previous entry defaults flag");
    equal(defaultPayload.defaults.petrol_sen, 5000, "previous petrol cost");
    const monthResponse = await invoke(
      summaries,
      "https://app.example.invalid/api/summaries?period=month&date=2026-03-03",
      { db },
    );
    const month = await monthResponse.response.json();
    equal(month.start, "2026-03-01", "month start");
    equal(month.end_exclusive, "2026-04-01", "month end");
  });

  await test("Fails closed for environment mismatch and database failures", async () => {
    const wrongEnvironment = new FakeD1();
    wrongEnvironment.environment = "production";
    const mismatch = await invoke(me, "https://app.example.invalid/api/me", {
      db: wrongEnvironment,
      environment: "staging",
    });
    equal(mismatch.response.status, 503, "database environment mismatch");
    const productionDb = new FakeD1();
    productionDb.environment = "production";
    const productionResponse = await invoke(me, "https://app.example.invalid/api/me", {
      db: productionDb,
      environment: "production",
    });
    equal(productionResponse.response.status, 200, "production database marker match");
    const failedDb = new FakeD1();
    failedDb.fail = true;
    const unavailable = await invoke(entries, "https://app.example.invalid/api/entries", { db: failedDb });
    equal(unavailable.response.status, 503, "database failure");
    const failedWriteDb = new FakeD1();
    failedWriteDb.failBatch = true;
    const failedWrite = await invoke(entries, "https://app.example.invalid/api/entries", {
      method: "POST",
      body: entryBody("2026-03-05"),
      idempotencyKey: uuid(13),
      db: failedWriteDb,
    });
    equal(failedWrite.response.status, 503, "database write failure");
    equal(failedWriteDb.entries.size, 0, "data preserved after failed write");
    const missingDb = await invoke(me, "https://app.example.invalid/api/me", { omitDb: true });
    equal(missingDb.response.status, 503, "missing database binding");
    const missingAccess = await invoke(me, "https://app.example.invalid/api/me", { omitAccessConfig: true });
    equal(missingAccess.response.status, 503, "missing Access configuration");
  });

  await test("Summary windows follow Monday weeks and calendar months", async () => {
    equal(businessDate(new Date("2026-03-01T16:30:00.000Z")), "2026-03-02", "Kuala Lumpur midnight rollover");
    const week = summaryWindow("week", "2026-03-01");
    equal(week.start, "2026-02-23", "Sunday week start");
    equal(week.endExclusive, "2026-03-02", "Sunday week end");
    const month = summaryWindow("month", "2026-12-15");
    equal(month.start, "2026-12-01", "month start");
    equal(month.endExclusive, "2027-01-01", "year rollover");
  });

  globalThis.fetch = originalFetch;
  summary.textContent = `${passed} passed, ${failed} failed.`;
  summary.dataset.result = failed === 0 ? "pass" : "fail";
}

run().catch((error) => {
  globalThis.fetch = originalFetch;
  summary.textContent = `Test harness failed: ${error.stack || error.message}`;
  summary.dataset.result = "fail";
});
