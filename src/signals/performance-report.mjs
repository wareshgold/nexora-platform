/**
 * Automatic performance reports for the channels.
 *
 * The owner asked the system to post the daily, weekly and monthly result
 * without a manual request, and to pin the posted report. Reports cover closed
 * trades only: signals that were rejected or never filled are not shown.
 *
 * A trade belongs to the period of its closing deal time in Tehran time
 * (UTC+3:30, Iran has no daylight saving since 2022). Results use the best
 * result of the trade: the highest TP the price actually reached (including
 * the Runner `favorable_extreme`), then risk free, then stop loss. The P&L is
 * the real Runner deal P&L on the 0.01 lot volume.
 *
 * Posting is idempotent per (report type, period, destination): the table
 * `performance_report_posts` records each sent message. The Worker calls
 * `runScheduledPerformanceReports` on its cron; `postPerformanceReport` can
 * also be called for one specific period.
 */
import { readRunnerResultReplyEvents } from "./runner-result-reply-source.mjs";
import { resolveBestSignalOutcomes } from "./signal-best-outcome-resolver.mjs";

const TEHRAN_OFFSET_MS = (3 * 60 + 30) * 60 * 1000;
const REPORT_TYPES = new Set(["DAILY", "WEEKLY", "MONTHLY"]);
const REPORT_DESTINATIONS = Object.freeze([
  Object.freeze({ destinationKey: "PUBLIC_FA", chatIdEnv: "TELEGRAM_PUBLIC_FA_CHAT_ID", locale: "fa" }),
  Object.freeze({ destinationKey: "PUBLIC_EN", chatIdEnv: "TELEGRAM_PUBLIC_EN_CHAT_ID", locale: "en" }),
  Object.freeze({ destinationKey: "VIP_FA", chatIdEnv: "TELEGRAM_VIP_FA_CHAT_ID", locale: "fa" }),
  Object.freeze({ destinationKey: "VIP_EN", chatIdEnv: "TELEGRAM_VIP_EN_CHAT_ID", locale: "en" }),
]);
const TP_EMOJI = Object.freeze(["🥇", "🥈", "🥉", "🚀"]);
const LINK_CHUNK_SIZE = 50;
const MAX_REPORT_SIGNALS = 2000;
const DIVIDER = "━━━━━━━━━━━━━━";
const REPORT_TABLE_SQL = `CREATE TABLE IF NOT EXISTS performance_report_posts (
  report_type TEXT NOT NULL,
  period_key TEXT NOT NULL,
  destination_key TEXT NOT NULL,
  message_id TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  posted_at TEXT NOT NULL,
  trades INTEGER,
  net_profit REAL,
  PRIMARY KEY (report_type, period_key, destination_key)
)`;

const LABELS = Object.freeze({
  fa: Object.freeze({
    DAILY: "📊 XAUUSD | گزارش روزانه",
    WEEKLY: "🏆 XAUUSD | گزارش هفتگی",
    MONTHLY: "📆 XAUUSD | گزارش ماهانه",
    range: "بازه",
    date: "تاریخ",
    weekJoiner: "تا",
    trades: "📈 معاملات بسته‌شده",
    riskFree: "🛡️ ریسک‌فری",
    stopLoss: "🛑 حد ضرر",
    gross: "💰 سود ناخالص",
    commission: "💸 کمیسیون",
    net: "✅ سود خالص با لات 0.01",
    currency: "دلار",
  }),
  en: Object.freeze({
    DAILY: "📊 XAUUSD | Daily report",
    WEEKLY: "🏆 XAUUSD | Weekly report",
    MONTHLY: "📆 XAUUSD | Monthly report",
    range: "Range",
    date: "Date",
    weekJoiner: "to",
    trades: "📈 Closed trades",
    riskFree: "🛡️ Risk free",
    stopLoss: "🛑 Stop loss",
    gross: "💰 Gross profit",
    commission: "💸 Commission",
    net: "✅ Net profit with 0.01 lot",
    currency: "USD",
  }),
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function signedMoney(value) {
  const rounded = round2(value);
  return (rounded >= 0 ? "+" : "-") + Math.abs(rounded).toFixed(2);
}

function plainMoney(value) {
  return Math.abs(round2(value)).toFixed(2);
}

function addDays(dateStr, days) {
  const date = new Date(dateStr + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addMonths(dateStr, months) {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = index % 12 + 1;
  return String(nextYear).padStart(4, "0") + "-" + String(nextMonth).padStart(2, "0") + "-01";
}

function validDateString(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
}

/** Tehran calendar fields for an instant. */
export function tehranParts(now) {
  const ms = now instanceof Date ? now.getTime() : (typeof now === "number" ? now : Date.parse(now));
  if (!Number.isFinite(ms)) throw new TypeError("invalid_report_time");
  const shifted = new Date(ms + TEHRAN_OFFSET_MS);
  return {
    date: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
    day: shifted.getUTCDate(),
  };
}

function tehranMidnightUtc(dateStr) {
  return new Date(dateStr + "T00:00:00+03:30").toISOString();
}

/** Period windows (Tehran dates, end exclusive) for a manual report request. */
export function resolveReportWindow(reportType, periodKey) {
  if (!REPORT_TYPES.has(reportType)) throw new TypeError("invalid_report_type");
  if (reportType === "DAILY") {
    if (!validDateString(periodKey)) throw new TypeError("invalid_report_period");
    return Object.freeze({ reportType, periodKey, startDate: periodKey, endDate: addDays(periodKey, 1) });
  }
  if (reportType === "WEEKLY") {
    if (!validDateString(periodKey)) throw new TypeError("invalid_report_period");
    return Object.freeze({ reportType, periodKey, startDate: periodKey, endDate: addDays(periodKey, 7) });
  }
  if (typeof periodKey !== "string" || !/^\d{4}-\d{2}$/.test(periodKey)) {
    throw new TypeError("invalid_report_period");
  }
  const startDate = periodKey + "-01";
  return Object.freeze({ reportType, periodKey, startDate, endDate: addMonths(startDate, 1) });
}

/**
 * Reports due at this instant. The cron runs every 5 minutes, so the first
 * ten minutes after Tehran midnight open the window for the previous period.
 * Daily: previous day. Weekly: previous Saturday-Friday week (posted on
 * Saturday). Monthly: previous calendar month (posted on day 1).
 */
export function duePerformanceReports(now = new Date()) {
  const parts = tehranParts(now);
  if (parts.hour !== 0 || parts.minute >= 10) return Object.freeze([]);
  const reports = [];
  const yesterday = addDays(parts.date, -1);
  reports.push(Object.freeze({
    reportType: "DAILY", periodKey: yesterday, startDate: yesterday, endDate: parts.date,
  }));
  if (parts.weekday === 6) {
    const start = addDays(parts.date, -7);
    reports.push(Object.freeze({
      reportType: "WEEKLY", periodKey: start, startDate: start, endDate: parts.date,
    }));
  }
  if (parts.day === 1) {
    const start = addMonths(parts.date, -1);
    reports.push(Object.freeze({
      reportType: "MONTHLY", periodKey: start.slice(0, 7), startDate: start, endDate: parts.date,
    }));
  }
  return Object.freeze(reports);
}

function emptyStats() {
  return {
    trades: 0,
    tp: { 1: 0, 2: 0, 3: 0, 4: 0 },
    tpTotal: 0,
    riskFree: 0,
    loss: 0,
    grossProfit: 0,
    commission: 0,
    netProfit: 0,
  };
}

async function closingDealsInWindow(db, { serverNamespace, accountFingerprint, startDate, endDate }) {
  const startUtc = tehranMidnightUtc(startDate);
  const endUtc = tehranMidnightUtc(endDate);
  const result = await db.prepare(
    `SELECT signal_id, raw_event_json, source_ts_utc
       FROM runner_lifecycle_event_evidence
      WHERE server_namespace=? AND account_fingerprint=?
        AND event_type='TELEGRAM_DEAL_LIFECYCLE'
        AND raw_event_json LIKE '%"reason":4%'
        AND julianday(source_ts_utc) >= julianday(?)
        AND julianday(source_ts_utc) < julianday(?)
      ORDER BY source_ts_utc, id`,
  ).bind(serverNamespace, accountFingerprint, startUtc, endUtc).all();
  const deals = new Map();
  for (const row of result?.results ?? []) {
    let raw = null;
    try { raw = JSON.parse(row.raw_event_json); } catch { continue; }
    if (!isRecord(raw) || raw.reason !== 4 || typeof row.signal_id !== "string") continue;
    // The latest closing deal of a signal is its final result.
    deals.set(row.signal_id, {
      profit: finiteNumber(raw.profit) ?? 0,
      net: finiteNumber(raw.net),
      commission: finiteNumber(raw.commission),
      swap: finiteNumber(raw.swap),
      closedAtUtc: row.source_ts_utc,
    });
  }
  return deals;
}

async function classifyClosedSignals(db, { serverNamespace, accountFingerprint, signalIds }) {
  const events = [];
  for (let i = 0; i < signalIds.length; i += LINK_CHUNK_SIZE) {
    const chunk = signalIds.slice(i, i + LINK_CHUNK_SIZE);
    const source = await readRunnerResultReplyEvents(db, {
      serverNamespace,
      accountFingerprint,
      links: chunk.map((signalId) => ({ originalSignalId: signalId, runnerSignalId: signalId })),
    });
    if (source.status !== "OK") throw new Error("report_source_" + source.status);
    events.push(...source.events);
  }
  const outcomes = new Map();
  for (const outcome of resolveBestSignalOutcomes(events)) outcomes.set(outcome.signalId, outcome);
  return outcomes;
}

/** Closed-trade statistics for one period (Tehran dates, end exclusive). */
export async function collectReportStats(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (!isRecord(input)) throw new TypeError("invalid_report_stats_input");
  const serverNamespace = input.serverNamespace;
  const accountFingerprint = input.accountFingerprint;
  if (typeof serverNamespace !== "string" || !serverNamespace) throw new TypeError("invalid_server_namespace");
  if (typeof accountFingerprint !== "string" || !/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) {
    throw new TypeError("invalid_account_fingerprint");
  }
  if (!validDateString(input.startDate) || !validDateString(input.endDate)) {
    throw new TypeError("invalid_report_window");
  }
  const deals = await closingDealsInWindow(db, {
    serverNamespace, accountFingerprint, startDate: input.startDate, endDate: input.endDate,
  });
  if (deals.size === 0) return Object.freeze({ ...emptyStats(), outcomes: Object.freeze({}) });
  if (deals.size > MAX_REPORT_SIGNALS) throw new Error("report_signal_limit_exceeded");
  const outcomes = await classifyClosedSignals(db, {
    serverNamespace, accountFingerprint, signalIds: [...deals.keys()].sort(),
  });
  const stats = emptyStats();
  const breakdown = {};
  for (const [signalId, deal] of deals) {
    const outcome = outcomes.get(signalId);
    if (outcome?.status === "VERIFIED" && outcome.kind === "RR_REACHED" &&
        Number.isInteger(outcome.highestRrReached) && outcome.highestRrReached >= 1 &&
        outcome.highestRrReached <= 4) {
      stats.tp[outcome.highestRrReached] += 1;
      stats.tpTotal += 1;
      breakdown[signalId] = "TP" + outcome.highestRrReached;
    } else if (outcome?.status === "VERIFIED" && outcome.kind === "RISK_FREE") {
      stats.riskFree += 1;
      breakdown[signalId] = "RISK_FREE";
    } else if (outcome?.status === "VERIFIED" &&
               (outcome.kind === "LOSS" || outcome.kind === "STOP_LOSS_REACHED")) {
      stats.loss += 1;
      breakdown[signalId] = "STOP_LOSS";
    } else if ((deal.net ?? deal.profit) >= 0) {
      stats.riskFree += 1;
      breakdown[signalId] = "RISK_FREE";
    } else {
      stats.loss += 1;
      breakdown[signalId] = "STOP_LOSS";
    }
    const net = deal.net ?? deal.profit;
    stats.grossProfit += deal.profit;
    stats.netProfit += net;
    stats.trades += 1;
  }
  stats.grossProfit = round2(stats.grossProfit);
  stats.netProfit = round2(stats.netProfit);
  stats.commission = round2(stats.grossProfit - stats.netProfit);
  return Object.freeze({ ...stats, outcomes: Object.freeze(breakdown) });
}

/** Report message text for one channel language. */
export function renderPerformanceReportText(input) {
  if (!isRecord(input)) throw new TypeError("invalid_report_input");
  const { reportType, startDate, endDate, stats } = input;
  const locale = input.locale === "en" ? "en" : "fa";
  if (!REPORT_TYPES.has(reportType)) throw new TypeError("invalid_report_type");
  if (!stats || typeof stats.trades !== "number") throw new TypeError("invalid_report_stats");
  const labels = LABELS[locale];
  const lastDate = addDays(endDate, -1);
  const lines = [labels[reportType]];
  if (reportType === "DAILY") {
    lines.push("🗓 " + labels.date + ": " + startDate);
  } else {
    lines.push("🗓 " + labels.range + ": " + startDate + " " + labels.weekJoiner + " " + lastDate);
  }
  lines.push(DIVIDER);
  lines.push(labels.trades + ": " + stats.trades);
  for (let level = 1; level <= 4; level += 1) {
    const count = stats.tp?.[level] ?? 0;
    if (count > 0) lines.push(TP_EMOJI[level - 1] + " TP" + level + ": " + count);
  }
  lines.push(labels.riskFree + ": " + stats.riskFree);
  lines.push(labels.stopLoss + ": " + stats.loss);
  lines.push(DIVIDER);
  if (locale === "en") {
    const dollar = (value) => (round2(value) >= 0 ? "+$" : "-$") + Math.abs(round2(value)).toFixed(2);
    lines.push(labels.gross + ": " + dollar(stats.grossProfit));
    lines.push(labels.commission + ": $" + plainMoney(stats.commission));
    lines.push(labels.net + ": " + dollar(stats.netProfit));
  } else {
    lines.push(labels.gross + ": " + signedMoney(stats.grossProfit) + " " + labels.currency);
    lines.push(labels.commission + ": " + plainMoney(stats.commission) + " " + labels.currency);
    lines.push(labels.net + ": " + signedMoney(stats.netProfit) + " " + labels.currency);
  }
  return lines.join("\n");
}

async function callTelegram(fetchImpl, botToken, method, body) {
  if (typeof botToken !== "string" || !botToken) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN_MISSING" };
  }
  try {
    const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok || !payload?.ok) {
      return { ok: false, error: payload?.description ?? ("HTTP_" + response.status) };
    }
    return { ok: true, result: payload.result };
  } catch (error) {
    return { ok: false, error: error?.message ?? "FETCH_FAILED" };
  }
}

async function ensureReportTable(db) {
  await db.prepare(REPORT_TABLE_SQL).run();
}

async function alreadyPosted(db, reportType, periodKey) {
  const rows = await db.prepare(
    "SELECT destination_key FROM performance_report_posts WHERE report_type=? AND period_key=?",
  ).bind(reportType, periodKey).all();
  return (rows?.results ?? []).length > 0;
}

/**
 * Post one report for one period to the four channels, pin the new message
 * and unpin the older report of the same type. Nothing is sent twice for the
 * same report type and period.
 */
export async function postPerformanceReport(env, input = {}) {
  if (!env?.DB) return Object.freeze({ status: "DATABASE_NOT_CONFIGURED" });
  const serverNamespace = env.RESULT_REPLY_SERVER_NAMESPACE;
  const accountFingerprint = env.RESULT_REPLY_ACCOUNT_FINGERPRINT;
  if (!serverNamespace || !accountFingerprint) {
    return Object.freeze({ status: "REPORT_NOT_CONFIGURED" });
  }
  let window;
  if (input.startDate !== undefined && input.endDate !== undefined) {
    window = { reportType: input.reportType, periodKey: input.periodKey, startDate: input.startDate, endDate: input.endDate };
  } else {
    window = resolveReportWindow(input.reportType, input.periodKey);
  }
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const nowIso = (input.now instanceof Date ? input.now : new Date(input.now ?? Date.now())).toISOString();
  await ensureReportTable(env.DB);
  if (input.force !== true && await alreadyPosted(env.DB, window.reportType, window.periodKey)) {
    return Object.freeze({ status: "ALREADY_POSTED", reportType: window.reportType, periodKey: window.periodKey });
  }
  const stats = await collectReportStats(env.DB, {
    serverNamespace: serverNamespace,
    accountFingerprint: accountFingerprint,
    startDate: window.startDate,
    endDate: window.endDate,
  });
  if (stats.trades === 0) {
    return Object.freeze({
      status: "NO_CLOSED_TRADES", reportType: window.reportType, periodKey: window.periodKey, stats,
    });
  }
  const results = [];
  for (const destination of REPORT_DESTINATIONS) {
    const chatId = env[destination.chatIdEnv];
    if (!chatId) {
      results.push(Object.freeze({ destinationKey: destination.destinationKey, status: "CHAT_ID_MISSING" }));
      continue;
    }
    const text = renderPerformanceReportText({
      reportType: window.reportType, startDate: window.startDate, endDate: window.endDate,
      stats, locale: destination.locale,
    });
    const sent = await callTelegram(fetchImpl, env.TELEGRAM_BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text,
      disable_notification: true,
    });
    if (!sent.ok || sent.result?.message_id === undefined) {
      results.push(Object.freeze({
        destinationKey: destination.destinationKey, status: "SEND_FAILED", error: sent.error ?? "NO_MESSAGE_ID",
      }));
      continue;
    }
    const messageId = String(sent.result.message_id);
    await env.DB.prepare(
      `INSERT OR REPLACE INTO performance_report_posts
         (report_type, period_key, destination_key, message_id, pinned, posted_at, trades, net_profit)
       VALUES (?,?,?,?,0,?,?,?)`,
    ).bind(window.reportType, window.periodKey, destination.destinationKey, messageId,
      nowIso, stats.trades, stats.netProfit).run();
    const pinned = await callTelegram(fetchImpl, env.TELEGRAM_BOT_TOKEN, "pinChatMessage", {
      chat_id: chatId,
      message_id: Number(messageId),
      disable_notification: true,
    });
    let pinStatus = "PINNED";
    if (pinned.ok) {
      await env.DB.prepare(
        "UPDATE performance_report_posts SET pinned=1 WHERE report_type=? AND period_key=? AND destination_key=?",
      ).bind(window.reportType, window.periodKey, destination.destinationKey).run();
    } else {
      pinStatus = "PIN_FAILED";
      console.error("REPORT_PIN_ERR", destination.destinationKey, pinned.error);
    }
    // Keep one pinned report of each type per channel: unpin the older ones.
    const previous = await env.DB.prepare(
      `SELECT period_key, message_id FROM performance_report_posts
        WHERE report_type=? AND destination_key=? AND period_key<>? AND pinned=1`,
    ).bind(window.reportType, destination.destinationKey, window.periodKey).all();
    for (const row of previous?.results ?? []) {
      const unpinned = await callTelegram(fetchImpl, env.TELEGRAM_BOT_TOKEN, "unpinChatMessage", {
        chat_id: chatId,
        message_id: Number(row.message_id),
      });
      if (unpinned.ok) {
        await env.DB.prepare(
          "UPDATE performance_report_posts SET pinned=0 WHERE report_type=? AND period_key=? AND destination_key=?",
        ).bind(window.reportType, row.period_key, destination.destinationKey).run();
      }
    }
    results.push(Object.freeze({
      destinationKey: destination.destinationKey, status: "SENT", messageId, pin: pinStatus,
    }));
  }
  return Object.freeze({
    status: results.some((item) => item.status === "SENT") ? "POSTED" : "POST_FAILED",
    reportType: window.reportType,
    periodKey: window.periodKey,
    startDate: window.startDate,
    endDate: window.endDate,
    stats: Object.freeze({ ...stats, outcomes: undefined }),
    results: Object.freeze(results),
  });
}

/** Entry point for the Worker cron: post every report due at this time. */
export async function runScheduledPerformanceReports(env, options = {}) {
  if (!env?.DB) return Object.freeze({ status: "DATABASE_NOT_CONFIGURED", reports: Object.freeze([]) });
  const now = options.now ? new Date(options.now) : new Date();
  const due = duePerformanceReports(now);
  if (due.length === 0) return Object.freeze({ status: "NOT_DUE", reports: Object.freeze([]) });
  const reports = [];
  for (const item of due) {
    try {
      reports.push(await postPerformanceReport(env, { ...item, now, fetchImpl: options.fetchImpl }));
    } catch (error) {
      console.error("PERFORMANCE_REPORT_ERR", item.reportType, error?.message);
      reports.push(Object.freeze({ status: "ERROR", reportType: item.reportType, error: error?.message }));
    }
  }
  return Object.freeze({ status: "DONE", reports: Object.freeze(reports) });
}
