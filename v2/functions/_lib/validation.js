import { HttpError } from "./http.js";

const ENTRY_FIELDS = [
  "work_date",
  "gross_sen",
  "hours_hundredths",
  "petrol_sen",
  "rental_sen",
  "other_sen",
];
const MONEY_FIELDS = ["gross_sen", "petrol_sen", "rental_sen", "other_sen"];

export function calculateHourlyRate(netSen, hoursHundredths) {
  if (hoursHundredths === 0) return null;
  const magnitude = BigInt(Math.abs(netSen)) * 100n;
  const divisor = BigInt(hoursHundredths);
  const roundedCents = (2n * magnitude + divisor) / (2n * divisor);
  if (roundedCents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new HttpError(400, "rate_out_of_range", "The hourly rate exceeds the supported calculation range.");
  }
  const signedCents = netSen < 0 ? -roundedCents : roundedCents;
  return Number(signedCents) / 100;
}

export function isValidBusinessDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseDate(value, label = "date") {
  if (!isValidBusinessDate(value)) {
    throw new HttpError(400, "invalid_date", `${label} must be a real date in YYYY-MM-DD format.`);
  }
  return value;
}

export function validateEntryInput(body, { update = false } = {}) {
  const allowedFields = update ? [...ENTRY_FIELDS, "expected_revision"] : ENTRY_FIELDS;
  if (Object.keys(body).some((key) => !allowedFields.includes(key))) {
    throw new HttpError(400, "unknown_field", "The request contains an unsupported field.");
  }

  for (const field of ENTRY_FIELDS) {
    if (!Object.hasOwn(body, field)) {
      throw new HttpError(400, "missing_field", `The ${field} field is required.`);
    }
  }

  parseDate(body.work_date, "work_date");

  for (const field of MONEY_FIELDS) {
    if (!Number.isSafeInteger(body[field]) || body[field] < 0) {
      throw new HttpError(400, "invalid_amount", `${field} must be a non-negative integer number of sen.`);
    }
  }

  if (!Number.isSafeInteger(body.hours_hundredths) ||
      body.hours_hundredths < 0 ||
      body.hours_hundredths > 2400) {
    throw new HttpError(400, "invalid_hours", "hours_hundredths must be an integer from 0 to 2400.");
  }

  const expenses = body.petrol_sen + body.rental_sen + body.other_sen;
  if (!Number.isSafeInteger(expenses) || !Number.isSafeInteger(body.gross_sen - expenses)) {
    throw new HttpError(400, "amount_out_of_range", "The combined amounts exceed the supported range.");
  }
  calculateHourlyRate(body.gross_sen - expenses, body.hours_hundredths);

  if (update && (!Number.isSafeInteger(body.expected_revision) || body.expected_revision < 1)) {
    throw new HttpError(400, "invalid_revision", "expected_revision must be a positive integer.");
  }

  const result = Object.fromEntries(ENTRY_FIELDS.map((field) => [field, body[field]]));
  if (update) result.expected_revision = body.expected_revision;
  return result;
}

export function validateExpectedRevision(body) {
  if (Object.keys(body).length !== 1 ||
      !Number.isSafeInteger(body.expected_revision) ||
      body.expected_revision < 1) {
    throw new HttpError(400, "invalid_revision", "Provide only a positive integer expected_revision.");
  }
  return body.expected_revision;
}

export function validateIdempotencyKey(request) {
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
    throw new HttpError(400, "invalid_idempotency_key", "A valid Idempotency-Key UUID is required.");
  }
  return key;
}

export function buildEntrySnapshot(row) {
  const netSen = row.gross_sen - row.petrol_sen - row.rental_sen - row.other_sen;
  return {
    entry_id: row.entry_id,
    work_date: row.work_date,
    gross_sen: row.gross_sen,
    hours_hundredths: row.hours_hundredths,
    petrol_sen: row.petrol_sen,
    rental_sen: row.rental_sen,
    other_sen: row.other_sen,
    net_sen: netSen,
    net_per_hour_rm: calculateHourlyRate(netSen, row.hours_hundredths),
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
