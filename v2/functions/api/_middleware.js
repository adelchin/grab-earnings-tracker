import {
  AuthenticationUnavailableError,
  validateAccessConfiguration,
  verifyAccessToken,
} from "../_lib/auth.js";
import { jsonResponse } from "../_lib/http.js";

function unavailable(message = "The API is not configured for this environment.") {
  return jsonResponse({ error: { code: "service_unavailable", message } }, 503);
}

export async function onRequest(context) {
  const { request, env, next } = context;
  if (!env.EARNINGS_DB ||
      !["staging", "production"].includes(env.APP_ENVIRONMENT)) {
    return unavailable();
  }

  let accessConfig;
  try {
    accessConfig = validateAccessConfiguration(env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
  } catch (error) {
    if (error instanceof AuthenticationUnavailableError) return unavailable();
    throw error;
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  let identity;
  try {
    identity = await verifyAccessToken(token, accessConfig);
  } catch (error) {
    if (error instanceof AuthenticationUnavailableError) {
      return unavailable("Authentication verification is temporarily unavailable.");
    }
    return jsonResponse({
      error: { code: "unauthenticated", message: "A valid Cloudflare Access identity is required." },
    }, 401);
  }

  let deployment;
  try {
    deployment = await env.EARNINGS_DB
      .prepare("SELECT environment_name FROM app_environment WHERE environment_key = ?")
      .bind("deployment")
      .first();
  } catch (error) {
    console.error("[api] environment lookup failed", error?.name || "Error");
    return unavailable("The environment database could not be reached.");
  }
  if (!deployment || deployment.environment_name !== env.APP_ENVIRONMENT) {
    return unavailable("The configured application environment does not match its database.");
  }

  let user;
  try {
    user = await env.EARNINGS_DB
      .prepare("SELECT user_id, role FROM app_users WHERE email = ? AND is_active = 1")
      .bind(identity.email)
      .first();
  } catch (error) {
    console.error("[api] identity lookup failed", error?.name || "Error");
    return unavailable("The identity database could not be reached.");
  }
  if (!user || !["driver", "observer"].includes(user.role)) {
    return jsonResponse({
      error: { code: "forbidden", message: "This identity is not authorized for the application." },
    }, 403);
  }

  context.data = context.data || {};
  context.data.user = { userId: user.user_id, role: user.role };

  try {
    const response = await next();
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store, private");
    headers.set("Pragma", "no-cache");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    console.error("[api] handler failed", error?.name || "Error");
    return unavailable("The request could not be completed.");
  }
}
