import { mapMt5DealSemantics } from "./mt5-deal-semantics.mjs";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toStepUnits(volume, step) {
  if (typeof volume !== "number" || !Number.isFinite(volume) || volume <= 0 ||
      typeof step !== "number" || !Number.isFinite(step) || step <= 0) return null;
  const ratio = volume / step;
  const units = Math.round(ratio);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(ratio)) * 16;
  if (!Number.isSafeInteger(units) || units <= 0 || Math.abs(ratio - units) > tolerance) return null;
  return units;
}

function sumFinite(rows, field) {
  let total = 0;
  for (const row of rows) {
    if (typeof row[field] !== "number" || !Number.isFinite(row[field])) return null;
    total += row[field];
    if (!Number.isFinite(total)) return null;
  }
  return total;
}

function blocked(status, reason, extra = {}) {
  return Object.freeze({
    status,
    reason,
    positionCompletion: "NOT_DETERMINED",
    outcomeClassification: "UNCLASSIFIED",
    grossProfitBeforeCommission: null,
    ...extra,
  });
}

/**
 * Reconcile one complete position-filtered MT5 deal export for ordinary
 * DEAL_ENTRY_IN / DEAL_ENTRY_OUT sequences only.
 *
 * It requires the official position-filtered query envelope and enum constants
 * captured from the installed MetaTrader5 package. Reversal, close-by, canceled
 * trade deals, ambiguous ordering, or volume inconsistencies are not guessed.
 */
export function reconcileMt5PositionDeals(batch) {
  if (!isRecord(batch)) throw new TypeError("invalid_mt5_position_batch");
  if (!["OK_EMPTY", "OK_WITH_ROWS"].includes(batch.status) ||
      batch.query?.kind !== "POSITION_ID" ||
      batch.query?.filter !== "DEAL_POSITION_ID" ||
      batch.query?.completeness_scope !== "ALL_DEALS_MATCHING_POSITION_ID_PER_OFFICIAL_API" ||
      batch.complete !== true || !Array.isArray(batch.rows) ||
      !Array.isArray(batch.quarantinedRows) || batch.quarantinedRows.length !== 0 ||
      !Number.isSafeInteger(batch.sourceRowCount) ||
      batch.sourceRowCount !== batch.rows.length + batch.quarantinedRows.length) {
    return blocked("BLOCKED", "POSITION_HISTORY_SCOPE_OR_COMPLETENESS_UNVERIFIED");
  }
  const positionId = batch.query.position_id;
  if (!Number.isSafeInteger(positionId) || positionId <= 0) {
    throw new TypeError("invalid_position_id");
  }
  if (!isRecord(batch.account) || !/^[A-Z]{3}$/.test(batch.account.currency ?? "") ||
      typeof batch.account.serverNamespace !== "string" || !batch.account.serverNamespace ||
      !/^sha256:[a-f0-9]{64}$/.test(batch.account.accountFingerprint ?? "")) {
    return blocked("BLOCKED", "ACCOUNT_CURRENCY_UNVERIFIED", { positionId });
  }
  if (!isRecord(batch.symbol) ||
      !/^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i.test(batch.symbol.name ?? "")) {
    return blocked("BLOCKED", "EXACT_XAUUSD_SYMBOL_REQUIRED", { positionId });
  }
  if (!isRecord(batch.terminal?.enumMetadata) || batch.terminal.enumMetadata.status !== "COMPLETE") {
    return blocked("BLOCKED", "MT5_ENUM_METADATA_INCOMPLETE", { positionId });
  }
  if (batch.rows.length === 0) {
    return blocked("NO_POSITION_DEALS", "POSITION_FILTER_RETURNED_NO_DEALS", {
      positionId, symbol: batch.symbol.name, accountCurrency: batch.account.currency,
    });
  }

  const tickets = new Set();
  const mapped = [];
  for (const row of batch.rows) {
    if (!isRecord(row) || !isRecord(row.rawDeal)) {
      return blocked("UNCLASSIFIED", "INVALID_POSITION_DEAL_ROW", { positionId });
    }
    const deal = row.rawDeal;
    if (deal.position_id !== positionId || deal.symbol !== batch.symbol.name ||
        !Number.isSafeInteger(deal.ticket) || deal.ticket <= 0 || tickets.has(deal.ticket)) {
      return blocked("UNCLASSIFIED", "POSITION_DEAL_IDENTITY_CONFLICT", { positionId });
    }
    tickets.add(deal.ticket);
    if (!Number.isSafeInteger(deal.time_msc) || deal.time_msc < 0) {
      return blocked("UNCLASSIFIED", "DEAL_TIME_MSC_MISSING", { positionId });
    }
    const semantics = mapMt5DealSemantics(deal, batch.terminal.enumMetadata);
    if (semantics.status !== "MAPPED_SOURCE_ENUMS") {
      return blocked("UNCLASSIFIED", "DEAL_ENUM_MAPPING_FAILED", {
        positionId, dealTicket: deal.ticket, enumReason: semantics.reason,
      });
    }
    mapped.push({ deal, semantics });
  }

  mapped.sort((a, b) => a.deal.time_msc - b.deal.time_msc || a.deal.ticket - b.deal.ticket);
  for (let index = 1; index < mapped.length; index += 1) {
    if (mapped[index - 1].deal.time_msc === mapped[index].deal.time_msc) {
      return blocked("REVIEW_REQUIRED", "DEAL_ORDER_WITHIN_MILLISECOND_AMBIGUOUS", { positionId });
    }
  }

  const tradeDeals = mapped.filter(({ semantics }) =>
    semantics.dealType === "BUY" || semantics.dealType === "SELL");
  const unsupported = mapped.find(({ semantics }) =>
    semantics.positionEffect === "POSITION_REVERSAL" ||
    semantics.positionEffect === "POSITION_CLOSE_BY" ||
    semantics.positionEffect === "CANCELLED_TRADE_DEAL");
  if (unsupported) {
    return blocked("REVIEW_REQUIRED", "REVERSAL_CLOSE_BY_OR_CANCELLED_DEAL_REQUIRES_POLICY", {
      positionId, dealTicket: unsupported.deal.ticket,
      positionEffect: unsupported.semantics.positionEffect,
    });
  }

  const step = batch.symbol.volume_step;
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
    return blocked("BLOCKED", "BROKER_VOLUME_STEP_UNAVAILABLE", { positionId });
  }

  let direction = null;
  let remainingUnits = 0;
  let enteredUnits = 0;
  let exitedUnits = 0;
  let closed = false;
  const entryTickets = [];
  const exitTickets = [];
  const reasonEvidence = [];
  let closeTimeMsc = null;

  for (const { deal, semantics } of mapped) {
    if (semantics.positionEffect === "NON_POSITION_FINANCIAL_DEAL") continue;
    if (semantics.positionEffect === "CANCELLED_TRADE_DEAL") {
      return blocked("REVIEW_REQUIRED", "CANCELLED_TRADE_DEAL_REQUIRES_POLICY", {
        positionId, dealTicket: deal.ticket,
      });
    }
    const units = toStepUnits(deal.volume, step);
    if (units === null) {
      return blocked("UNCLASSIFIED", "DEAL_VOLUME_NOT_ALIGNED_TO_BROKER_STEP", {
        positionId, dealTicket: deal.ticket,
      });
    }
    if (semantics.dealReason) {
      reasonEvidence.push({ dealTicket: deal.ticket, reason: semantics.dealReason });
    }

    if (semantics.positionEffect === "POSITION_ENTRY_OR_ADD") {
      if (closed) {
        return blocked("REVIEW_REQUIRED", "POSITION_REOPENED_WITH_SAME_POSITION_ID", { positionId });
      }
      if (direction === null) direction = semantics.dealType;
      if (semantics.dealType !== direction) {
        return blocked("UNCLASSIFIED", "ENTRY_DIRECTION_CONFLICT", { positionId, dealTicket: deal.ticket });
      }
      remainingUnits += units;
      enteredUnits += units;
      entryTickets.push(deal.ticket);
      continue;
    }

    if (semantics.positionEffect === "POSITION_EXIT") {
      if (direction === null || remainingUnits <= 0) {
        return blocked("UNCLASSIFIED", "EXIT_WITHOUT_OPEN_POSITION", { positionId, dealTicket: deal.ticket });
      }
      const expectedExitType = direction === "BUY" ? "SELL" : "BUY";
      if (semantics.dealType !== expectedExitType || units > remainingUnits) {
        return blocked("UNCLASSIFIED", "EXIT_DIRECTION_OR_VOLUME_CONFLICT", { positionId, dealTicket: deal.ticket });
      }
      remainingUnits -= units;
      exitedUnits += units;
      exitTickets.push(deal.ticket);
      closeTimeMsc = deal.time_msc;
      if (remainingUnits === 0) closed = true;
      continue;
    }

    return blocked("REVIEW_REQUIRED", "UNSUPPORTED_POSITION_EFFECT", {
      positionId, dealTicket: deal.ticket, positionEffect: semantics.positionEffect,
    });
  }

  if (tradeDeals.length === 0 || enteredUnits === 0) {
    return blocked("NO_POSITION_DEALS", "NO_BUY_SELL_POSITION_ACTIVITY", {
      positionId, symbol: batch.symbol.name, accountCurrency: batch.account.currency,
    });
  }
  const grossProfit = closed ? sumFinite(tradeDeals.map(({ deal }) => deal), "profit") : null;
  const commissions = closed ? sumFinite(tradeDeals.map(({ deal }) => deal), "commission") : null;
  const swaps = closed ? sumFinite(tradeDeals.map(({ deal }) => deal), "swap") : null;
  const fees = closed ? sumFinite(tradeDeals.map(({ deal }) => deal), "fee") : null;

  return Object.freeze({
    status: closed ? "CLOSED_RECONCILED" : "OPEN_VOLUME_REMAINS",
    reason: closed ? null : "POSITION_HAS_REMAINING_OPEN_VOLUME",
    positionId,
    symbol: batch.symbol.name,
    direction,
    accountCurrency: batch.account.currency,
    brokerVolumeStep: step,
    entryVolume: enteredUnits * step,
    exitVolume: exitedUnits * step,
    remainingVolume: remainingUnits * step,
    entryDealTickets: Object.freeze(entryTickets),
    exitDealTickets: Object.freeze(exitTickets),
    dealCount: mapped.length,
    positionCompletion: closed ? "CLOSED_BY_IN_OUT_VOLUME_MATCH" : "NOT_CLOSED",
    closeTimeMsc: closed ? closeTimeMsc : null,
    outcomeClassification: "UNCLASSIFIED",
    grossProfitBeforeCommission: grossProfit,
    commissionTotal: commissions,
    swapTotal: swaps,
    feeTotal: fees,
    financialCurrency: batch.account.currency,
    reasonEvidence: Object.freeze(reasonEvidence),
  });
}
