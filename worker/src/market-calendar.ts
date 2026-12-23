// US stock market calendar (NYSE / Nasdaq regular session), used when the live market-status
// service can't be reached. Source: https://www.nyse.com/markets/hours-calendars (checked Dec 23, 2026).
// Keep src/lib/market-calendar.ts and worker/src/market-calendar.ts identical (a test checks it).
// Add the next year's dates when NYSE publishes them; past the table, ordinary weekday hours apply.

/** Full-day closures, YYYY-MM-DD on the New York calendar. */
export const MARKET_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  // 2027
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  // 2028 (no New Year's Day holiday: Jan 1, 2028 is a Saturday)
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
]);

/** Early closes at 1:00 PM ET. */
export const MARKET_EARLY_CLOSES: ReadonlySet<string> = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);

export type ClockSession = "open" | "closed" | "pre" | "post";

/** New York calendar date, weekday and minutes after midnight for an instant. */
export function newYorkClock(now: Date): { date: string; weekday: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekday: get("weekday"),
    minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
  };
}

/** Regular-session state from the New York clock, holidays and 1 PM early closes included. */
export function sessionFromClock(now: Date = new Date()): ClockSession {
  const { date, weekday, minutes } = newYorkClock(now);
  if (weekday === "Sat" || weekday === "Sun" || MARKET_HOLIDAYS.has(date)) return "closed";
  const close = MARKET_EARLY_CLOSES.has(date) ? 13 * 60 : 16 * 60;
  if (minutes >= 570 && minutes < close) return "open";
  if (minutes >= 240 && minutes < 570) return "pre";
  if (minutes >= close && minutes < 1200) return "post";
  return "closed";
}
