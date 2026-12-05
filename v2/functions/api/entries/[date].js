import { batch, first, requireDatabase } from "../../_lib/database.js";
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
  validateExpectedRevision,
  validateIdempotencyKey,
} from "../../_lib/validation.js";

const WRITE_RECORD = `
  UPDATE daily_entries
  SET gross_sen = ?, hours_hundredths = ?, petrol_sen = ?,
      rental_sen = ?, other_sen = ?, revision = revision + 1,
      updated_by_user_id = ?, updated_at = ?
  WHERE work_date = ? AND revision = ? AND deleted_at IS NULL
`;

const WRITE_DELETE = `
  UPDATE daily_entries
  SET deleted_at = ?, deleted_by_user_id = ?, updated_by_user_id = ?,
      updated_at = ?, revision = revision + 1
  WHERE work_date = ? AND revision = ? AND deleted_at IS NULL
`;

const INSERT_EVENT_IF_CHANGED = `
  INSERT INTO entry_events (
    event_id, request_id, request_hash, entry_id, actor_user_id,
    action, revision, snapshot_json, occurred_at
  )
  SELECT ?, ?, ?, entry_id, ?, ?, revision, ?, ?
  FROM daily_entries
  WHERE work_date = ? AND revision = ? AND changes() = 1
`;

async function activeEntry(db, date) {
  return first(
    db,
    `SELECT * FROM active_daily_earnings WHERE work_date = ?`,
    date,
  );
}

async function saveEvent(db, statement, eventValues) {
  const [writeResult, eventResult] = await batch(db, [
    statement,
    db.prepare(INSERT_EVENT_IF_CHANGED).bind(...eventValues),
  ]);
  return writeResult?.meta?.changes === 1 && eventResult?.meta?.changes === 1;
}

async function updateEntry(context) {
  requireDriver(context);
  requireSameOrigin(context.request);
  const date = parseDate(context.params.date, "date");
  const requestId = validateIdempotencyKey(context.request);
  const body = validateEntryInput(await readJsonObject(context.request), { update: true });
  if (body.work_date !== date) {
    throw new HttpError(400, "date_mismatch", "The request date must match the entry URL.");
  }
  const db = requireDatabase(context);
  const path = `/api/entries/${date}`;
  const hash = await hashRequest("PUT", path, body);
  const replay = await findPriorRequest(db, requestId, hash, context.data.user.userId);
  if (replay) return jsonResponse({ entry: replay, replayed: true });

  const current = await activeEntry(db, date);
  if (!current) throw new HttpError(404, "entry_not_found", "No active record exists for this date.");
  if (current.revision !== body.expected_revision) {
    throw new HttpError(409, "revision_conflict", "This record changed elsewhere. Reload it before saving.");
  }

  const now = new Date().toISOString();
  const row = {
    ...current,
    ...body,
    revision: current.revision + 1,
    updated_at: now,
  };
  const snapshot = buildEntrySnapshot(row);
  const attempt = await writeWithIdempotency(
    db,
    requestId,
    hash,
    context.data.user.userId,
    () => saveEvent(db, db.prepare(WRITE_RECORD).bind(
      body.gross_sen,
      body.hours_hundredths,
      body.petrol_sen,
      body.rental_sen,
      body.other_sen,
      context.data.user.userId,
      now,
      date,
      body.expected_revision,
    ), [
      crypto.randomUUID(),
      requestId,
      hash,
      context.data.user.userId,
      "updated",
      JSON.stringify(snapshot),
      now,
      date,
      body.expected_revision + 1,
    ]),
  );
  if (attempt.replay) return jsonResponse({ entry: attempt.replay, replayed: true });

  if (!attempt.value) {
    const retry = await findPriorRequest(db, requestId, hash, context.data.user.userId);
    if (retry) return jsonResponse({ entry: retry, replayed: true });
    throw new HttpError(409, "revision_conflict", "This record changed elsewhere. Reload it before saving.");
  }
  return jsonResponse({ entry: snapshot, replayed: false });
}

async function deleteEntry(context) {
  requireDriver(context);
  requireSameOrigin(context.request);
  const date = parseDate(context.params.date, "date");
  const requestId = validateIdempotencyKey(context.request);
  const expectedRevision = validateExpectedRevision(await readJsonObject(context.request));
  const body = { expected_revision: expectedRevision };
  const db = requireDatabase(context);
  const path = `/api/entries/${date}`;
  const hash = await hashRequest("DELETE", path, body);
  const replay = await findPriorRequest(db, requestId, hash, context.data.user.userId);
  if (replay) return jsonResponse({ entry: replay, replayed: true });

  const current = await activeEntry(db, date);
  if (!current) throw new HttpError(404, "entry_not_found", "No active record exists for this date.");
  if (current.revision !== expectedRevision) {
    throw new HttpError(409, "revision_conflict", "This record changed elsewhere. Reload it before deleting.");
  }

  const now = new Date().toISOString();
  const snapshot = {
    ...buildEntrySnapshot(current),
    revision: expectedRevision + 1,
    updated_at: now,
    deleted_at: now,
  };
  const attempt = await writeWithIdempotency(
    db,
    requestId,
    hash,
    context.data.user.userId,
    () => saveEvent(db, db.prepare(WRITE_DELETE).bind(
      now,
      context.data.user.userId,
      context.data.user.userId,
      now,
      date,
      expectedRevision,
    ), [
      crypto.randomUUID(),
      requestId,
      hash,
      context.data.user.userId,
      "deleted",
      JSON.stringify(snapshot),
      now,
      date,
      expectedRevision + 1,
    ]),
  );
  if (attempt.replay) return jsonResponse({ entry: attempt.replay, replayed: true });

  if (!attempt.value) {
    const retry = await findPriorRequest(db, requestId, hash, context.data.user.userId);
    if (retry) return jsonResponse({ entry: retry, replayed: true });
    throw new HttpError(409, "revision_conflict", "This record changed elsewhere. Reload it before deleting.");
  }
  return jsonResponse({ entry: snapshot, replayed: false });
}

export const onRequest = withApiErrors(async (context) => {
  const unsupported = requireMethod(context.request, ["PUT", "DELETE"]);
  if (unsupported) return unsupported;
  if (context.request.method === "PUT") return updateEntry(context);
  return deleteEntry(context);
});
