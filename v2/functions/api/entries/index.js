import { all, batch, first, requireDatabase } from "../../_lib/database.js";
import {
  HttpError,
  jsonResponse,
  readJsonObject,
  requireDriver,
  requireMethod,
  requireSameOrigin,
  withApiErrors,
} from "../../_lib/http.js";
import {
  findPriorRequest,
  hashRequest,
  writeWithIdempotency,
} from "../../_lib/idempotency.js";
import {
  buildEntrySnapshot,
  parseDate,
  validateEntryInput,
  validateIdempotencyKey,
} from "../../_lib/validation.js";

const INSERT_ENTRY = `
  INSERT INTO daily_entries (
    entry_id, work_date, gross_sen, hours_hundredths,
    petrol_sen, rental_sen, other_sen, revision,
    created_by_user_id, updated_by_user_id, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
  ON CONFLICT(work_date) WHERE deleted_at IS NULL DO NOTHING
`;

const INSERT_EVENT_IF_CHANGED = `
  INSERT INTO entry_events (
    event_id, request_id, request_hash, entry_id, actor_user_id,
    action, revision, snapshot_json, occurred_at
  )
  SELECT ?, ?, ?, entry_id, ?, ?, revision, ?, ?
  FROM daily_entries
  WHERE entry_id = ? AND changes() = 1 AND revision = ?
`;

async function recordEvent(db, {
  requestId,
  hash,
  userId,
  entryId,
  action,
  revision,
  snapshot,
  occurredAt,
}) {
  const eventId = crypto.randomUUID();
  const results = await batch(db, [
    db.prepare(INSERT_ENTRY).bind(
      entryId,
      snapshot.work_date,
      snapshot.gross_sen,
      snapshot.hours_hundredths,
      snapshot.petrol_sen,
      snapshot.rental_sen,
      snapshot.other_sen,
      userId,
      userId,
      snapshot.created_at,
      occurredAt,
    ),
    db.prepare(INSERT_EVENT_IF_CHANGED).bind(
      eventId,
      requestId,
      hash,
      userId,
      action,
      JSON.stringify(snapshot),
      occurredAt,
      entryId,
      revision,
    ),
  ]);
  return results[0]?.meta?.changes === 1 && results[1]?.meta?.changes === 1;
}

async function listEntries(context) {
  const url = new URL(context.request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if ((from && !to) || (!from && to)) {
    throw new HttpError(400, "invalid_range", "Provide both from and to dates.");
  }

  let rows;
  if (from && to) {
    parseDate(from, "from");
    parseDate(to, "to");
    if (from > to) throw new HttpError(400, "invalid_range", "from must not be after to.");
    rows = await all(
      requireDatabase(context),
      `SELECT * FROM active_daily_earnings
       WHERE work_date >= ? AND work_date <= ?
       ORDER BY work_date DESC`,
      from,
      to,
    );
  } else {
    rows = await all(
      requireDatabase(context),
      `SELECT * FROM active_daily_earnings ORDER BY work_date DESC`,
    );
  }
  return jsonResponse({ entries: rows });
}

async function createEntry(context) {
  requireDriver(context);
  requireSameOrigin(context.request);
  const body = validateEntryInput(await readJsonObject(context.request));
  const requestId = validateIdempotencyKey(context.request);
  const db = requireDatabase(context);
  const hash = await hashRequest("POST", "/api/entries", body);
  const replay = await findPriorRequest(db, requestId, hash, context.data.user.userId);
  if (replay) return jsonResponse({ entry: replay, replayed: true });

  const now = new Date().toISOString();
  const row = {
    entry_id: crypto.randomUUID(),
    ...body,
    revision: 1,
    created_at: now,
    updated_at: now,
  };
  const snapshot = buildEntrySnapshot(row);
  const attempt = await writeWithIdempotency(
    db,
    requestId,
    hash,
    context.data.user.userId,
    () => recordEvent(db, {
    requestId,
    hash,
    userId: context.data.user.userId,
    entryId: row.entry_id,
    action: "created",
    revision: row.revision,
    snapshot,
    occurredAt: now,
    }),
  );
  if (attempt.replay) return jsonResponse({ entry: attempt.replay, replayed: true });

  if (!attempt.value) {
    const retry = await findPriorRequest(db, requestId, hash, context.data.user.userId);
    if (retry) return jsonResponse({ entry: retry, replayed: true });
    throw new HttpError(409, "duplicate_date", "An active record already exists for this date.");
  }
  return jsonResponse({ entry: snapshot, replayed: false }, 201);
}

export const onRequest = withApiErrors(async (context) => {
  const unsupported = requireMethod(context.request, ["GET", "POST"]);
  if (unsupported) return unsupported;
  if (context.request.method === "GET") return listEntries(context);
  return createEntry(context);
});
