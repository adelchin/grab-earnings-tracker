import { first } from "./database.js";
import { HttpError } from "./http.js";

export async function hashRequest(method, path, body) {
  const canonical = JSON.stringify([
    method,
    path,
    body.work_date ?? null,
    body.gross_sen ?? null,
    body.hours_hundredths ?? null,
    body.petrol_sen ?? null,
    body.rental_sen ?? null,
    body.other_sen ?? null,
    body.expected_revision ?? null,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function findPriorRequest(db, requestId, hash, userId) {
  const receipt = await first(
    db,
    `SELECT request_hash, actor_user_id, snapshot_json
       FROM entry_events WHERE request_id = ?`,
    requestId,
  );
  if (!receipt) return null;
  if (receipt.request_hash !== hash || receipt.actor_user_id !== userId) {
    throw new HttpError(409, "idempotency_conflict", "This Idempotency-Key was already used for a different request.");
  }
  try {
    return JSON.parse(receipt.snapshot_json);
  } catch {
    throw new HttpError(500, "invalid_receipt", "The saved request receipt could not be read.");
  }
}

export async function writeWithIdempotency(db, requestId, hash, userId, write) {
  try {
    return { value: await write(), replay: null };
  } catch (error) {
    const replay = await findPriorRequest(db, requestId, hash, userId);
    if (replay) return { value: null, replay };
    throw error;
  }
}
