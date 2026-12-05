import { HttpError } from "./http.js";
import { parseDate } from "./validation.js";

const BUSINESS_TIME_ZONE = "Asia/Kuala_Lumpur";

export function businessDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addUtcDays(dateString, days) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function summaryWindow(period, date = businessDate()) {
  parseDate(date, "date");
  if (period !== "week" && period !== "month") {
    throw new HttpError(400, "invalid_period", "period must be week or month.");
  }

  if (period === "week") {
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    const daysSinceMonday = (weekday + 6) % 7;
    const start = addUtcDays(date, -daysSinceMonday);
    return { start, endExclusive: addUtcDays(start, 7) };
  }

  const start = `${date.slice(0, 7)}-01`;
  const [year, month] = date.slice(0, 7).split("-").map(Number);
  const endExclusive = month === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { start, endExclusive };
}
