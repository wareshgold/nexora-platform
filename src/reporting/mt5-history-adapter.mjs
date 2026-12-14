/**
 * Pure, read-only adapter for MT5 history_deals_get results.
 * No terminal connection, position reconciliation, P/L calculation, outcome classification, or publication.
 */

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function requiredText(value) { return typeof value === "string" && value.trim().length > 0; }
function isExactGoldSymbol(value) { return typeof value === "string" && /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i.test(value); }
function cloneJsonValue(value, path = "value") {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") { if (!Number.isFinite(value)) throw new TypeError("non_finite_number:" + path); return value; }
  if (Array.isArray(value)) return value.map((item, index) => cloneJsonValue(item, path + "[" + index + "]"));
  if (isRecord(value)) {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new TypeError("undefined_value:" + path + "." + key);
      output[key] = cloneJsonValue(item, path + "." + key);
    }
    return output;
  }
  throw new TypeError("unsupported_json_value:" + path);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
/** Stable JSON representation used to hash immutable raw deal evidence. */
export function stableSerializeMt5RawDeal(rawDeal) {
  if (!isRecord(rawDeal)) throw new TypeError("raw_deal_must_be_object");
  return stableJson(cloneJsonValue(rawDeal, "rawDeal"));
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}
function sourceError(reason, input, extra = {}) {
  let lastError = null;
  try { lastError = input.lastError == null ? null : cloneJsonValue(input.lastError, "lastError"); }
  catch { lastError = { preservation: "FAILED" }; }
  return freezeDeep({ status: "SOURCE_ERROR", complete: false, reason, query: input.query ?? null,
    capturedAt: input.capturedAt ?? null, lastError, rows: [], quarantinedRows: [], ...extra });
}

/**
 * Adapt an already-returned MT5 history result. Caller supplies a stable broker/server
 * namespace and privacy-safe account fingerprint. Raw deal fields remain unchanged.
 * Empty array means valid empty history; null/undefined means source error.
 */
export function adaptMt5HistoryDeals(input) {
  if (!isRecord(input)) throw new TypeError("invalid_adapter_input");
  const { result, account, symbol } = input;
  // Preserve an upstream failure reason even when account metadata could not be read.
  if (result === null || result === undefined) return sourceError(input.sourceErrorReason ?? "HISTORY_API_RETURNED_NONE", input);
  if (!Array.isArray(result)) return sourceError("HISTORY_API_RESULT_NOT_ARRAY", input);
  if (!isRecord(account) || !requiredText(account.serverNamespace) || account.serverNamespace.length > 160 ||
      !/^sha256:[a-f0-9]{64}$/.test(account.accountFingerprint) || !/^[A-Z]{3}$/.test(account.currency ?? "")) {
    return sourceError("ACCOUNT_NAMESPACE_OR_CURRENCY_MISSING", input);
  }
  if (!isRecord(symbol) || !isExactGoldSymbol(symbol.name) || symbol.name.length > 64) {
    return sourceError("EXACT_XAUUSD_SYMBOL_REQUIRED", input);
  }

  let safeAccount, safeSymbol, safeQuery, safeTerminal, safeCapturedAt;
  try {
    safeAccount = cloneJsonValue({ serverNamespace: account.serverNamespace, accountFingerprint: account.accountFingerprint, currency: account.currency }, "account");
    safeSymbol = cloneJsonValue(symbol, "symbol");
    safeQuery = input.query == null ? null : cloneJsonValue(input.query, "query");
    safeTerminal = input.terminal == null ? null : cloneJsonValue(input.terminal, "terminal");
    safeCapturedAt = input.capturedAt == null ? null : cloneJsonValue(input.capturedAt, "capturedAt");
  } catch (error) {
    return sourceError("METADATA_NOT_JSON_SAFE", input, { detail: error instanceof Error ? error.message : "unknown_error" });
  }

  let upstreamQuarantinedRows = [];
  if (input.quarantinedRows !== undefined) {
    if (!Array.isArray(input.quarantinedRows)) {
      return sourceError("UPSTREAM_QUARANTINE_LIST_NOT_ARRAY", input);
    }
    try { upstreamQuarantinedRows = cloneJsonValue(input.quarantinedRows, "quarantinedRows"); }
    catch (error) {
      return sourceError("UPSTREAM_QUARANTINE_NOT_JSON_SAFE", input, {
        detail: error instanceof Error ? error.message : "unknown_error",
      });
    }
  }

  const rows = [], quarantinedRows = [...upstreamQuarantinedRows];
  for (let index = 0; index < result.length; index += 1) {
    const sourceRow = result[index];
    if (!isRecord(sourceRow)) { quarantinedRows.push({ index, reason: "DEAL_ROW_NOT_OBJECT", rawDeal: null }); continue; }
    let rawDeal;
    try { rawDeal = cloneJsonValue(sourceRow, "result[" + index + "]"); }
    catch (error) { quarantinedRows.push({ index, reason: "DEAL_ROW_NOT_JSON_SAFE", detail: error instanceof Error ? error.message : "unknown_error", rawDeal: null }); continue; }
    if (!Number.isSafeInteger(rawDeal.ticket) || rawDeal.ticket <= 0) {
      quarantinedRows.push({ index, reason: "DEAL_TICKET_MISSING_OR_INVALID", rawDeal }); continue;
    }
    if (rawDeal.symbol !== safeSymbol.name) {
      quarantinedRows.push({ index, reason: "DEAL_SYMBOL_MISMATCH", rawDeal }); continue;
    }
    const dealKey = [safeAccount.serverNamespace, safeAccount.accountFingerprint, String(rawDeal.ticket)].join(":");
    rows.push({ dealKey, rawDeal });
  }
  const sourceCompletenessVerified = input.complete !== false;
  const complete = quarantinedRows.length === 0 && sourceCompletenessVerified;
  const sourceRowCount = Number.isSafeInteger(input.sourceRowCount) && input.sourceRowCount >= 0
    ? input.sourceRowCount : result.length;
  return freezeDeep({ status: sourceRowCount === 0 ? "OK_EMPTY" : "OK_WITH_ROWS",
    complete,
    reason: quarantinedRows.length > 0 ? "ONE_OR_MORE_ROWS_QUARANTINED"
      : (sourceCompletenessVerified ? null : "SOURCE_COMPLETENESS_UNVERIFIED"),
    query: safeQuery, capturedAt: safeCapturedAt, terminal: safeTerminal, account: safeAccount,
    symbol: safeSymbol, sourceRowCount, rows, quarantinedRows });
}

/** In-memory reference store for deterministic tests; not production persistence. */
export function ingestMt5HistoryBatch(store, batch) {
  if (!(store instanceof Map)) throw new TypeError("store_must_be_map");
  if (!isRecord(batch) || !["OK_WITH_ROWS", "OK_EMPTY", "SOURCE_ERROR"].includes(batch.status) ||
      !Array.isArray(batch.rows) || !Array.isArray(batch.quarantinedRows)) throw new TypeError("invalid_history_batch");
  if (batch.status === "SOURCE_ERROR") return freezeDeep({ accepted: false, reason: batch.reason ?? "SOURCE_ERROR", inserted: 0, duplicates: 0, conflicts: [], quarantined: batch.quarantinedRows.length });
  let inserted = 0, duplicates = 0;
  const conflicts = [];
  for (const item of batch.rows) {
    if (!isRecord(item) || !requiredText(item.dealKey) || !isRecord(item.rawDeal) ||
        !Number.isSafeInteger(item.rawDeal.ticket) || item.rawDeal.ticket <= 0) {
      conflicts.push({ dealKey: item?.dealKey ?? null, reason: "INVALID_ADAPTED_ROW" }); continue;
    }
    const existing = store.get(item.dealKey);
    if (existing === undefined) { store.set(item.dealKey, freezeDeep(cloneJsonValue(item))); inserted += 1; continue; }
    if (stableJson(existing.rawDeal) === stableJson(item.rawDeal)) duplicates += 1;
    else conflicts.push({ dealKey: item.dealKey, reason: "CONFLICTING_DUPLICATE_PAYLOAD" });
  }
  return freezeDeep({ accepted: true, complete: batch.complete === true && conflicts.length === 0, inserted, duplicates, conflicts, quarantined: batch.quarantinedRows.length });
}