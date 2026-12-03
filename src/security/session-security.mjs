import { hasAllowedOrigin } from "./request-validation.mjs";

const encoder = new TextEncoder();
const toBase64Url = (bytes) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
};

export async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Generate independent opaque session and synchronizer-CSRF tokens. */
export async function createSessionCredentials() {
  const sessionBytes = crypto.getRandomValues(new Uint8Array(32));
  const csrfBytes = crypto.getRandomValues(new Uint8Array(32));
  const sessionToken = toBase64Url(sessionBytes);
  const csrfToken = toBase64Url(csrfBytes);
  return {
    sessionToken,
    sessionIdHash: await sha256Hex(sessionToken),
    csrfToken,
    csrfTokenHash: await sha256Hex(csrfToken),
  };
}

function constantTimeHexEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

/**
 * Enforce exact trusted Origin and a session-bound synchronizer token for
 * cookie-authenticated state-changing requests.
 *
 * The caller must first resolve a valid, unexpired, non-revoked session and
 * pass that session's stored csrf_token_hash. This helper does not authenticate
 * the cookie or perform session lookup.
 */
export async function verifyCsrfRequest(request, trustedOrigin, storedCsrfTokenHash) {
  if (!request || !["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase())) return false;
  if (typeof trustedOrigin !== "string" || trustedOrigin.length === 0) return false;
  let trusted;
  try {
    trusted = new URL(trustedOrigin).origin;
  } catch {
    return false;
  }
  const origin = request.headers.get("Origin");
  if (!origin || origin === "null") return false;
  try {
    if (new URL(origin).origin !== trusted) return false;
  } catch {
    return false;
  }
  const token = request.headers.get("X-CSRF-Token");
  if (!token || typeof storedCsrfTokenHash !== "string" || storedCsrfTokenHash.length !== 64) return false;
  const suppliedHash = await sha256Hex(token);
  return constantTimeHexEqual(suppliedHash, storedCsrfTokenHash);
}

/** Cookie attributes for an opaque server-side session identifier. */
export const SESSION_COOKIE_OPTIONS = Object.freeze({
  httpOnly: true,
  secure: true,
  sameSite: "Strict",
  path: "/",
});
