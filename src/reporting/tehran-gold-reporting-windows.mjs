const TIME_ZONE = "Asia/Tehran";

function asDate(value) {
  if (value === null || value === undefined || value === "") throw new TypeError("invalid_as_of_instant");
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("invalid_as_of_instant");
  return date;
}

function zonedParts(instant, timeZone = TIME_ZONE) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal")
    .map((part) => [part.type, Number(part.value)]));
  return { year: values.year, month: values.month, day: values.day,
    hour: values.hour, minute: values.minute, second: values.second };
}

function addCalendarDays(date, days) {
  const value = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

function dateKey(date) {
  return [date.year, String(date.month).padStart(2, "0"), String(date.day).padStart(2, "0")].join("-");
}

/** Convert a Tehran wall-clock boundary to an exact UTC instant using Intl timezone rules. */
function localMidnightUtc(date) {
  const targetAsUtc = Date.UTC(date.year, date.month - 1, date.day, 0, 0, 0);
  let guess = targetAsUtc;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(guess));
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day,
      actual.hour, actual.minute, actual.second);
    const correction = targetAsUtc - actualAsUtc;
    guess += correction;
    if (correction === 0) break;
  }
  const verified = zonedParts(new Date(guess));
  if (verified.year !== date.year || verified.month !== date.month ||
      verified.day !== date.day || verified.hour !== 0 ||
      verified.minute !== 0 || verified.second !== 0) {
    throw new Error("tehran_midnight_conversion_unverified");
  }
  return new Date(guess);
}

function buildWindow(kind, startDate, endDateExclusive) {
  const start = localMidnightUtc(startDate);
  const end = localMidnightUtc(endDateExclusive);
  if (end.getTime() <= start.getTime()) throw new Error("invalid_tehran_reporting_window");
  return Object.freeze({
    kind,
    timeZone: TIME_ZONE,
    startLocalDate: dateKey(startDate),
    endLocalDateExclusive: dateKey(endDateExclusive),
    startUtc: start.toISOString(),
    endUtcExclusive: end.toISOString(),
    durationMilliseconds: end.getTime() - start.getTime(),
    boundary: "TEHRAN_LOCAL_MIDNIGHT",
  });
}

/** The most recently completed Tehran calendar day at the supplied instant. */
export function getLastClosedTehranDailyWindow(asOf) {
  const instant = asDate(asOf);
  const localToday = zonedParts(instant);
  const endDate = { year: localToday.year, month: localToday.month, day: localToday.day };
  const startDate = addCalendarDays(endDate, -1);
  return buildWindow("DAILY", startDate, endDate);
}

/**
 * The most recently completed Monday-Friday Tehran reporting week.
 * The exclusive end is Saturday 00:00 Tehran. This returns the previous
 * completed week until the current week's Friday has ended.
 */
export function getLastClosedTehranWeeklyWindow(asOf) {
  const instant = asDate(asOf);
  const local = zonedParts(instant);
  const localDate = { year: local.year, month: local.month, day: local.day };
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const daysSinceSaturday = (weekday + 1) % 7;
  const endDate = addCalendarDays(localDate, -daysSinceSaturday);
  const startDate = addCalendarDays(endDate, -5);
  return buildWindow("WEEKLY", startDate, endDate);
}
