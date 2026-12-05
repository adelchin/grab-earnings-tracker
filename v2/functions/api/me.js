import { jsonResponse, requireUser, withApiErrors } from "../_lib/http.js";

export const onRequest = withApiErrors(async (context) => {
  const user = requireUser(context);
  return jsonResponse({ user_id: user.userId, role: user.role });
});
