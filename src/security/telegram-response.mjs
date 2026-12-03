/**
 * Execute a Telegram Bot API JSON request and reject both HTTP and Telegram
 * application-level failures. The token must be supplied by a secret binding.
 *
 * @param {(input:RequestInfo|URL,init?:RequestInit)=>Promise<Response>} fetchImpl
 * @param {string} endpoint
 * @param {object} payload
 * @returns {Promise<any>}
 */
export async function callTelegramJson(fetchImpl, endpoint, payload) {
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("telegram_invalid_response");
  }

  if (!response.ok || !data || data.ok !== true) {
    const description = typeof data?.description === "string" ? data.description : "request_failed";
    throw new Error(`telegram_api_error:${response.status}:${description.slice(0, 160)}`);
  }
  return data.result;
}
