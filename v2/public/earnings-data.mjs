const BUSINESS_TIME_ZONE = "Asia/Kuala_Lumpur";
const MONEY_PATTERN = /^\d+(?:\.\d{1,2})?$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isBusinessDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function malaysiaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function shiftDate(date, days) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function periodBounds(period, date) {
  if (!isBusinessDate(date)) throw new Error("Choose a valid date.");
  if (period === "day") return { from: date, to: date, days: 1 };

  if (period === "week") {
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    const from = shiftDate(date, -((weekday + 6) % 7));
    const to = shiftDate(from, 6);
    return { from, to, days: 7 };
  }

  if (period === "month") {
    const [year, month] = date.slice(0, 7).split("-").map(Number);
    const from = `${date.slice(0, 7)}-01`;
    const to = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    return { from, to, days: Number(to.slice(-2)) };
  }

  throw new Error("Choose daily, weekly, or monthly.");
}

export function elapsedPeriodDays(period, date, now = malaysiaDate()) {
  const bounds = periodBounds(period, date);
  const through = period === "day" ? date : (date < now ? date : now);
  const end = through < bounds.to ? through : bounds.to;
  if (end < bounds.from) return 0;
  return Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${bounds.from}T00:00:00Z`)) / 86_400_000) + 1;
}

function parseHundredths(value, label) {
  if (typeof value !== "string" || !MONEY_PATTERN.test(value.trim())) {
    throw new Error(`${label} must be a non-negative number with up to two decimal places.`);
  }
  const [whole, fraction = ""] = value.trim().split(".");
  const scaled = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${label} is too large.`);
  }
  return Number(scaled);
}

export function parseMoneyToSen(value, label = "Amount") {
  return parseHundredths(value, label);
}

export function parseHoursToHundredths(value) {
  const hours = parseHundredths(value, "Driving hours");
  if (hours > 2400) throw new Error("Driving hours must be between 0 and 24.");
  return hours;
}

export function summarizeEntries(entries) {
  return entries.reduce((totals, entry) => {
    totals.grossSen += entry.gross_sen;
    totals.petrolSen += entry.petrol_sen;
    totals.rentalSen += entry.rental_sen;
    totals.otherSen += entry.other_sen;
    totals.netSen += entry.net_sen;
    totals.hoursHundredths += entry.hours_hundredths;
    totals.entryCount += 1;
    return totals;
  }, {
    grossSen: 0,
    petrolSen: 0,
    rentalSen: 0,
    otherSen: 0,
    netSen: 0,
    hoursHundredths: 0,
    entryCount: 0,
  });
}

export function targetProgress(netSen, days, targetSen = 33300) {
  const goalSen = days * targetSen;
  const percent = days <= 0
    ? 0
    : goalSen === 0
    ? (netSen >= 0 ? 100 : 0)
    : Math.max(0, Math.min(100, netSen / goalSen * 100));
  return { goalSen, percent };
}

function isEditingValue(value) {
  return value === null || (
    value !== null &&
    typeof value === "object" &&
    typeof value.entry_id === "string" &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 1
  );
}

function isPendingValue(value) {
  if (value === null) return true;
  if (value === null || typeof value !== "object" || !UUID_PATTERN.test(value.key)) return false;
  if (value.method !== "POST" && value.method !== "PUT") return false;
  if (!value.body || typeof value.body !== "object" || !isBusinessDate(value.body.work_date)) return false;
  if (!Number.isSafeInteger(value.body.gross_sen) ||
      value.body.gross_sen < 0 ||
      !Number.isSafeInteger(value.body.hours_hundredths) ||
      value.body.hours_hundredths < 0 ||
      value.body.hours_hundredths > 2400 ||
      !["petrol_sen", "rental_sen", "other_sen"].every((key) =>
        Number.isSafeInteger(value.body[key]) && value.body[key] >= 0
      )) return false;
  if (value.method === "POST") return value.path === "/api/entries";
  return value.path === `/api/entries/${value.body.work_date}` &&
    Number.isSafeInteger(value.body.expected_revision) &&
    value.body.expected_revision >= 1;
}

function isDraft(value) {
  return value !== null &&
    typeof value === "object" &&
    value.version === 1 &&
    value.form !== null &&
    typeof value.form === "object" &&
    (value.form.work_date === "" || isBusinessDate(value.form.work_date)) &&
    ["gross", "hours", "petrol", "rental", "other"].every((key) => typeof value.form[key] === "string") &&
    isEditingValue(value.editing) &&
    isPendingValue(value.pending);
}

export function createDraftStore(storage, userId) {
  if (typeof userId !== "string" || !userId) throw new Error("A user ID is required for draft storage.");
  const key = `grab-earnings-v2.draft.${userId}`;
  return {
    load() {
      const saved = storage.getItem(key);
      if (saved === null) return null;
      const draft = JSON.parse(saved);
      if (!isDraft(draft)) throw new Error("The saved local draft has an unexpected format.");
      return draft;
    },
    save(draft) {
      if (!isDraft(draft)) throw new Error("The local draft is incomplete or invalid.");
      storage.setItem(key, JSON.stringify(draft));
    },
    clear() {
      storage.removeItem(key);
    },
  };
}
