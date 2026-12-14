const ENTRY_CONSTANTS = Object.freeze({
  DEAL_ENTRY_IN: "POSITION_ENTRY_OR_ADD",
  DEAL_ENTRY_OUT: "POSITION_EXIT",
  DEAL_ENTRY_INOUT: "POSITION_REVERSAL",
  DEAL_ENTRY_OUT_BY: "POSITION_CLOSE_BY",
});
const TYPE_CONSTANTS = Object.freeze({
  DEAL_TYPE_BUY: "BUY",
  DEAL_TYPE_SELL: "SELL",
  DEAL_TYPE_BALANCE: "BALANCE",
  DEAL_TYPE_CREDIT: "CREDIT",
  DEAL_TYPE_CHARGE: "CHARGE",
  DEAL_TYPE_CORRECTION: "CORRECTION",
  DEAL_TYPE_BONUS: "BONUS",
  DEAL_TYPE_COMMISSION: "COMMISSION",
  DEAL_TYPE_COMMISSION_DAILY: "COMMISSION_DAILY",
  DEAL_TYPE_COMMISSION_MONTHLY: "COMMISSION_MONTHLY",
  DEAL_TYPE_COMMISSION_AGENT_DAILY: "COMMISSION_AGENT_DAILY",
  DEAL_TYPE_COMMISSION_AGENT_MONTHLY: "COMMISSION_AGENT_MONTHLY",
  DEAL_TYPE_INTEREST: "INTEREST",
  DEAL_TYPE_BUY_CANCELED: "BUY_CANCELED",
  DEAL_TYPE_SELL_CANCELED: "SELL_CANCELED",
  DEAL_TYPE_DIVIDEND: "DIVIDEND",
  DEAL_TYPE_DIVIDEND_FRANKED: "DIVIDEND_FRANKED",
  DEAL_TYPE_TAX: "TAX",
});
const REASON_CONSTANTS = Object.freeze({
  DEAL_REASON_CLIENT: "CLIENT_EXECUTION_REASON",
  DEAL_REASON_MOBILE: "MOBILE_EXECUTION_REASON",
  DEAL_REASON_WEB: "WEB_EXECUTION_REASON",
  DEAL_REASON_EXPERT: "EXPERT_ADVISOR_EXECUTION_REASON",
  DEAL_REASON_SL: "STOP_LOSS_ACTIVATION_REASON",
  DEAL_REASON_TP: "TAKE_PROFIT_ACTIVATION_REASON",
  DEAL_REASON_SO: "STOP_OUT_REASON",
  DEAL_REASON_ROLLOVER: "ROLLOVER_REASON",
  DEAL_REASON_VMARGIN: "VARIATION_MARGIN_REASON",
  DEAL_REASON_SPLIT: "SPLIT_REASON",
  DEAL_REASON_CORPORATE_ACTION: "CORPORATE_ACTION_REASON",
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mapEnum(value, definitions, constants) {
  const matches = Object.entries(definitions)
    .filter(([name]) => Object.hasOwn(constants, name) && constants[name] === value)
    .map(([, semantic]) => semantic);
  return matches.length === 1 ? matches[0] : null;
}

function uniqueConstants(definitions, constants) {
  const values = Object.keys(definitions)
    .filter((name) => Object.hasOwn(constants, name))
    .map((name) => constants[name]);
  return values.length === new Set(values).size;
}

/**
 * Map one raw MT5 deal's numeric enums using constants captured from the
 * installed MetaTrader5 Python module at collection time.
 *
 * The output describes source enum meaning only. It never asserts position
 * completion, customer outcome, TP1, Risk Free, trailing exit, or P/L.
 */
export function mapMt5DealSemantics(rawDeal, enumMetadata) {
  if (!isRecord(rawDeal)) throw new TypeError("raw_mt5_deal_required");
  if (!isRecord(enumMetadata) || enumMetadata.status !== "COMPLETE" ||
      !isRecord(enumMetadata.constants)) {
    return Object.freeze({ status: "UNCLASSIFIED", reason: "ENUM_METADATA_INCOMPLETE" });
  }
  const constants = enumMetadata.constants;
  if (!uniqueConstants(ENTRY_CONSTANTS, constants) ||
      !uniqueConstants(TYPE_CONSTANTS, constants) ||
      !uniqueConstants(REASON_CONSTANTS, constants)) {
    return Object.freeze({ status: "UNCLASSIFIED", reason: "ENUM_CONSTANT_COLLISION" });
  }
  const requiredNames = [
    ...Object.keys(ENTRY_CONSTANTS),
    ...Object.keys(TYPE_CONSTANTS),
    ...Object.keys(REASON_CONSTANTS),
  ];
  if (requiredNames.some((name) => !Number.isSafeInteger(constants[name]))) {
    return Object.freeze({ status: "UNCLASSIFIED", reason: "ENUM_CONSTANT_SET_INCOMPLETE" });
  }

  const dealType = mapEnum(rawDeal.type, TYPE_CONSTANTS, constants);
  const dealEntry = mapEnum(rawDeal.entry, ENTRY_CONSTANTS, constants);
  const dealReason = mapEnum(rawDeal.reason, REASON_CONSTANTS, constants);
  if (!dealType || !dealEntry || !dealReason) {
    return Object.freeze({
      status: "UNCLASSIFIED",
      reason: "RAW_DEAL_ENUM_VALUE_UNMAPPED",
      dealType,
      dealEntry,
      dealReason,
    });
  }

  const isTradeDeal = dealType === "BUY" || dealType === "SELL";
  const isCancelledTradeDeal = dealType === "BUY_CANCELED" || dealType === "SELL_CANCELED";
  const positionId = Number.isSafeInteger(rawDeal.position_id) && rawDeal.position_id > 0
    ? rawDeal.position_id : null;
  const volume = typeof rawDeal.volume === "number" && Number.isFinite(rawDeal.volume) && rawDeal.volume > 0
    ? rawDeal.volume : null;
  if ((isTradeDeal || isCancelledTradeDeal) && (positionId === null || volume === null)) {
    return Object.freeze({
      status: "UNCLASSIFIED",
      reason: "POSITION_ID_OR_VOLUME_INVALID",
      dealType,
      dealEntry,
      dealReason,
    });
  }

  return Object.freeze({
    status: "MAPPED_SOURCE_ENUMS",
    dealType,
    dealEntry,
    positionEffect: isTradeDeal
      ? ENTRY_CONSTANTS[Object.keys(ENTRY_CONSTANTS).find((name) => constants[name] === rawDeal.entry)]
      : (isCancelledTradeDeal ? "CANCELLED_TRADE_DEAL" : "NON_POSITION_FINANCIAL_DEAL"),
    dealReason,
    positionId,
    volume,
    positionCompletion: "NOT_DETERMINED",
    customerOutcome: "NOT_DETERMINED",
  });
}
