import { HttpError } from "./http.js";

const CLOCK_SKEW_SECONDS = 60;
const MAX_TOKEN_LENGTH = 16_384;
const JWKS_CACHE_MS = 30 * 60 * 1000;

let cachedJwks;
let cachedJwksExpiry = 0;
let cachedJwksUrl;

export class AuthenticationUnavailableError extends Error {}

function base64UrlDecode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJsonSegment(segment) {
  try {
    const bytes = base64UrlDecode(segment);
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }
}

export function validateAccessConfiguration(teamDomain, audience) {
  let domain;
  try {
    domain = new URL(teamDomain);
  } catch {
    throw new AuthenticationUnavailableError("Access team domain is not configured correctly.");
  }

  if (domain.protocol !== "https:" ||
      !/^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(domain.hostname) ||
      domain.port ||
      domain.username ||
      domain.password ||
      domain.pathname !== "/" ||
      domain.search ||
      domain.hash ||
      typeof audience !== "string" ||
      !audience.trim()) {
    throw new AuthenticationUnavailableError("Access team domain or audience is not configured correctly.");
  }

  return {
    issuer: domain.origin,
    audience: audience.trim(),
    jwksUrl: `${domain.origin}/cdn-cgi/access/certs`,
  };
}

async function loadJwks(jwksUrl, forceRefresh = false) {
  if (!forceRefresh &&
      cachedJwksUrl === jwksUrl &&
      cachedJwks &&
      Date.now() < cachedJwksExpiry) return cachedJwks;
  let response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    response = await fetch(jwksUrl, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    throw new AuthenticationUnavailableError("Access signing keys could not be fetched.");
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new AuthenticationUnavailableError("Access signing keys could not be fetched.");
  }
  let value;
  try {
    value = await response.json();
  } catch {
    throw new AuthenticationUnavailableError("Access signing keys were invalid.");
  }
  if (!value || !Array.isArray(value.keys) || value.keys.length === 0) {
    throw new AuthenticationUnavailableError("Access signing keys were invalid.");
  }
  cachedJwks = value;
  cachedJwksUrl = jwksUrl;
  cachedJwksExpiry = Date.now() + JWKS_CACHE_MS;
  return value;
}

export async function verifyAccessToken(token, config) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  const header = decodeJsonSegment(parts[0]);
  const claims = decodeJsonSegment(parts[1]);
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" ||
      header.crit !== undefined ||
      !claims || typeof claims !== "object" || Array.isArray(claims)) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let signature;
  try {
    signature = base64UrlDecode(parts[2]);
  } catch {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }
  let jwks = await loadJwks(config.jwksUrl);
  let jwk = jwks.keys.find((key) => key.kid === header.kid);
  if (!jwk) {
    jwks = await loadJwks(config.jwksUrl, true);
    jwk = jwks.keys.find((key) => key.kid === header.kid);
  }

  if (!jwk || jwk.kty !== "RSA" ||
      (jwk.alg && jwk.alg !== "RS256") ||
      (jwk.use && jwk.use !== "sig")) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  let validSignature = false;
  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    validSignature = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      signingInput,
    );
  } catch {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!validSignature ||
      claims.iss !== config.issuer ||
      !audiences.includes(config.audience) ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= now - CLOCK_SKEW_SECONDS ||
      (claims.nbf !== undefined &&
        (!Number.isFinite(claims.nbf) || claims.nbf > now + CLOCK_SKEW_SECONDS)) ||
      typeof claims.email !== "string" ||
      !claims.email.trim()) {
    throw new HttpError(401, "invalid_token", "Authentication could not be verified.");
  }

  return { email: claims.email.trim().toLowerCase() };
}
