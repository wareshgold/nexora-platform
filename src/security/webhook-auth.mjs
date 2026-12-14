/**
 * Verify Telegram's webhook secret token before parsing or processing an update.
 * Uses Web Crypto so this module runs in Cloudflare Workers and modern Node.
 *
 * This helper is not wired to the protected production Worker.
 */
const encoder = new TextEncoder();

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

/**
 * Compare fixed-size SHA-256 digests without an early-exit byte comparison.
 * JavaScript runtimes do not promise formal constant-time execution.
 */
async function sameSecret(left, right) {
  const [a, b] = await Promise.all([digest(left), digest(right)]);
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a[i] ^ b[i];
  return difference === 0;
}

/**
 * @param {Request} request
 * @param {string | undefined | null} expectedSecret
 * @returns {Promise<boolean>}
 */
export async function verifyTelegramWebhookSecret(request, expectedSecret) {
  if (typeof expectedSecret !== "string" || expectedSecret.length === 0) return false;
  const supplied = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (typeof supplied !== "string" || supplied.length === 0) return false;
  return sameSecret(supplied, expectedSecret);
}
