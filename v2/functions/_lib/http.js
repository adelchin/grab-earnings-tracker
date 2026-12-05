export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function jsonResponse(body, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  responseHeaders.set("Cache-Control", "no-store, private");
  responseHeaders.set("Pragma", "no-cache");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

export function withApiErrors(handler) {
  return async (context) => {
    try {
      return await handler(context);
    } catch (error) {
      if (error instanceof HttpError) {
        return jsonResponse({
          error: { code: error.code, message: error.message },
        }, error.status);
      }

      console.error("[api] request failed", error?.name || "Error");
      return jsonResponse({
        error: {
          code: "internal_error",
          message: "The request could not be completed. Please retry.",
        },
      }, 500);
    }
  };
}

export function requireUser(context) {
  if (!context.data?.user) {
    throw new HttpError(401, "unauthenticated", "Authentication is required.");
  }
  return context.data.user;
}

export function requireDriver(context) {
  const user = requireUser(context);
  if (user.role !== "driver") {
    throw new HttpError(403, "forbidden", "Driver access is required.");
  }
  return user;
}

export async function readJsonObject(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "unsupported_media_type", "Send the request as JSON.");
  }

  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > 16_384) {
    throw new HttpError(413, "request_too_large", "The request is too large.");
  }

  let value;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > 16_384) {
      throw new HttpError(413, "request_too_large", "The request is too large.");
    }
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_json", "The request body must be valid JSON.");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "invalid_body", "The request body must be a JSON object.");
  }
  return value;
}

export function requireSameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin || origin !== new URL(request.url).origin) {
    throw new HttpError(403, "invalid_origin", "The request origin could not be verified.");
  }
}

export function requireMethod(request, methods) {
  if (!methods.includes(request.method)) {
    return new Response(null, {
      status: 405,
      headers: {
        Allow: methods.join(", "),
        "Cache-Control": "no-store, private",
      },
    });
  }
  return null;
}
