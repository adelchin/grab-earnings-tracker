import { first, requireDatabase } from "../_lib/database.js";
import { summaryWindow } from "../_lib/business-time.js";
import { HttpError, jsonResponse, requireMethod, withApiErrors } from "../_lib/http.js";
import { calculateHourlyRate } from "../_lib/validation.js";

export const onRequest = withApiErrors(async (context) => {
  const unsupported = requireMethod(context.request, ["GET"]);
  if (unsupported) return unsupported;

  const url = new URL(context.request.url);
  const period = url.searchParams.get("period");
  const date = url.searchParams.get("date") || undefined;
  if (url.searchParams.getAll("period").length !== 1 || url.searchParams.getAll("date").length > 1) {
    throw new HttpError(400, "invalid_query", "Provide one period and at most one date.");
  }
  const { start, endExclusive } = summaryWindow(period, date);
  const row = await first(
    requireDatabase(context),
    `SELECT
       COUNT(*) AS entry_count,
       COALESCE(SUM(net_sen), 0) AS net_sen,
       COALESCE(SUM(hours_hundredths), 0) AS hours_hundredths
     FROM active_daily_earnings
     WHERE work_date >= ? AND work_date < ?`,
    start,
    endExclusive,
  );
  if (!Number.isSafeInteger(row.entry_count) ||
      !Number.isSafeInteger(row.net_sen) ||
      !Number.isSafeInteger(row.hours_hundredths)) {
    throw new HttpError(503, "summary_out_of_range", "The requested summary exceeds the supported calculation range.");
  }
  const hoursHundredths = row.hours_hundredths;
  let weightedRate;
  try {
    weightedRate = calculateHourlyRate(row.net_sen, hoursHundredths);
  } catch {
    throw new HttpError(503, "summary_out_of_range", "The requested summary exceeds the supported calculation range.");
  }
  return jsonResponse({
    period,
    start,
    end_exclusive: endExclusive,
    entry_count: row.entry_count,
    net_sen: row.net_sen,
    total_hours: hoursHundredths / 100,
    weighted_net_per_hour_rm: weightedRate,
  });
});
