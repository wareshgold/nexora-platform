import { verifyTelegramWebhookSecret } from "./webhook-auth.mjs";

const json = (body, status) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

/**
 * Read a request body with a hard byte limit without buffering unbounded input.
 * @param {Request} request
 * @param {number} maxBytes
 * @returns {Promise<string | null>}
 */
async function readBoundedBody(request, maxBytes) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("request body too large");
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * Create a Telegram webhook handler.
 *
 * repository.claimUpdate(updateId) MUST atomically claim a new, retryable, or
 * lease-expired update and return an opaque lease token; return null if another
 * worker owns it or it is already processed.
 * repository.markProcessed/markFailed must verify the lease token.
 *
 * @param {{secret: string, repository: {claimUpdate:(id:number)=>Promise<boolean>,markProcessed:(id:number)=>Promise<void>,markFailed:(id:number,code:string)=>Promise<void>}, dispatch:(update:object)=>Promise<void>, maxBodyBytes?:number}} options
 */
export function createTelegramWebhookHandler(options) {
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new TypeError("maxBodyBytes must be a positive safe integer");
  }

  return async function handle(request) {
    // Authentication deliberately precedes content inspection and body parsing.
    if (!(await verifyTelegramWebhookSecret(request, options.secret))) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
      return json({ ok: false, error: "unsupported_media_type" }, 415);
    }

    const declaredLength = request.headers.get("content-length");
    if (declaredLength !== null) {
      const length = Number(declaredLength);
      if (!Number.isSafeInteger(length) || length < 0) {
        return json({ ok: false, error: "invalid_content_length" }, 400);
      }
      if (length > maxBodyBytes) return json({ ok: false, error: "payload_too_large" }, 413);
    }

    let raw;
    try {
      raw = await readBoundedBody(request, maxBodyBytes);
    } catch {
      return json({ ok: false, error: "invalid_body_encoding" }, 400);
    }
    if (raw === null) return json({ ok: false, error: "payload_too_large" }, 413);

    let update;
    try {
      update = JSON.parse(raw);
    } catch {
      return json({ ok: false, error: "invalid_json" }, 400);
    }
    if (!update || typeof update !== "object" || Array.isArray(update)
      || !Number.isSafeInteger(update.update_id) || update.update_id < 0) {
      return json({ ok: false, error: "invalid_update" }, 400);
    }

    let claimed;
    try {
      claimed = await options.repository.claimUpdate(update.update_id);
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    if (!claimed) return json({ ok: true, duplicate: true }, 200);
    const leaseToken = typeof claimed === "string" ? claimed : null;

    try {
      await options.dispatch(update);
      await options.repository.markProcessed(update.update_id, leaseToken);
      return json({ ok: true, duplicate: false }, 200);
    } catch {
      try {
        await options.repository.markFailed(update.update_id, "dispatch_failed", leaseToken);
      } catch {
        // Preserve the retry response; durable recovery is the repository's responsibility.
      }
      return json({ ok: false, error: "processing_failed" }, 503);
    }
  };
}
