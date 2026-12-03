/**
 * Small, dependency-free validators for untrusted HTTP input.
 * Business-specific maximums must be supplied by the calling route.
 */

export function isPositiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/**
 * @param {unknown} value
 * @param {number} maxItems route-defined hard limit
 * @returns {number[] | null}
 */
export function parseUniquePositiveIds(value, maxItems) {
  if (!Array.isArray(value) || !Number.isSafeInteger(maxItems) || maxItems < 1) return null;
  if (value.length < 1 || value.length > maxItems) return null;
  const ids = value.map((item) => typeof item === "string" && item.trim() !== "" ? Number(item) : item);
  if (!ids.every(isPositiveSafeInteger)) return null;
  if (new Set(ids).size !== ids.length) return null;
  return ids;
}

/**
 * Accept an ISO-8601 timestamp with an explicit timezone; reject locale dates
 * and timezone-free values. Returns normalized UTC ISO or null.
 * @param {unknown} value
 * @returns {string | null}
 */
export function parseIsoTimestamp(value) {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(input)) return null;
  const datePart = input.slice(0, 10).split("-").map(Number);
  const [year, month, day] = datePart;
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (calendarCheck.getUTCFullYear() !== year || calendarCheck.getUTCMonth() !== month - 1 || calendarCheck.getUTCDate() !== day) return null;
  const timestamp = Date.parse(input);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString();
}

/**
 * Validate a bounded string without silently truncating it.
 * @param {unknown} value
 * @param {number} maxLength
 * @param {{ allowEmpty?: boolean }} [options]
 */
export function isBoundedString(value, maxLength, options = {}) {
  if (typeof value !== "string" || !Number.isSafeInteger(maxLength) || maxLength < 0) return false;
  if (!options.allowEmpty && value.trim().length === 0) return false;
  return value.length <= maxLength;
}

/**
 * Require a browser Origin header and compare it to the request origin or an
 * explicit allowlist. Non-browser machine clients should use a separate auth
 * mechanism and route policy, not bypass this check implicitly.
 * @param {Request} request
 * @param {string[]} [allowedOrigins]
 */
export function hasAllowedOrigin(request, allowedOrigins = []) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  let normalized;
  try {
    normalized = new URL(origin).origin;
  } catch {
    return false;
  }
  let requestOrigin;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }
  return normalized === requestOrigin || allowedOrigins.includes(normalized);
}
