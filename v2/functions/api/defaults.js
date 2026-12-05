import { first, requireDatabase } from "../_lib/database.js";
import { businessDate } from "../_lib/business-time.js";
import { jsonResponse, requireMethod, withApiErrors } from "../_lib/http.js";

export const onRequest = withApiErrors(async (context) => {
  const unsupported = requireMethod(context.request, ["GET"]);
  if (unsupported) return unsupported;

  const row = await first(
    requireDatabase(context),
    `SELECT petrol_sen, rental_sen, other_sen
     FROM active_daily_earnings
     WHERE work_date < ?
     ORDER BY work_date DESC
     LIMIT 1`,
    businessDate(),
  );
  return jsonResponse({
    defaults: row || { petrol_sen: 0, rental_sen: 0, other_sen: 0 },
    based_on_previous_entry: Boolean(row),
  });
});
