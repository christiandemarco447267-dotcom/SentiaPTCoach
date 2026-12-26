// A symbol's low–high for one market day (Dec 25, 2026), so an edited fill price stays realistic.
//
//   GET /dayrange?symbol=AAPL&date=2026-12-18   → { symbol, date, low, high }   (404 when unknown)
//
// Source: Yahoo's chart API daily bars (split-adjusted; the app scales them back by later splits).
// Cached per symbol+day for 12 hours in this Worker instance; 30 requests a minute per visitor.

import { MemoryRateLimiter } from "./ratelimit";
import { QUOTABLE_SYMBOL_RE } from "./limits";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CACHE_MS = 12 * 3_600_000;
const cache = new Map<string, { at: number; range: { low: number; high: number } | null }>();
const limiter = new MemoryRateLimiter(30, 60_000);

export function resetDayRangeCache() {
  cache.clear();
  (limiter as unknown as { hits: Map<string, unknown> }).hits.clear();
}

/** The New York calendar date of a Unix time (seconds). */
function nyDate(sec: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(sec * 1000));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Yahoo chart JSON → that New York day's low and high, or null. */
export function parseDayRange(body: unknown, date: string): { low: number; high: number } | null {
  const result = (body as { chart?: { result?: { timestamp?: unknown; indicators?: { quote?: { low?: unknown; high?: unknown }[] } }[] } } | null)?.chart?.result?.[0];
  const ts = Array.isArray(result?.timestamp) ? (result.timestamp as unknown[]) : [];
  const q = result?.indicators?.quote?.[0];
  const lows = Array.isArray(q?.low) ? (q.low as unknown[]) : [];
  const highs = Array.isArray(q?.high) ? (q.high as unknown[]) : [];
  for (let i = 0; i < ts.length; i += 1) {
    const t = Number(ts[i]);
    if (!(t > 0) || nyDate(t) !== date) continue;
    const low = Number(lows[i]);
    const high = Number(highs[i]);
    if (low > 0 && high >= low && Number.isFinite(high)) return { low: Math.round(low * 100) / 100, high: Math.round(high * 100) / 100 };
  }
  return null;
}

/**
 * That day's low–high for a symbol (cached 12 h): the range, null when the source has no data for the
 * day (a holiday, an unknown ticker), or "unavailable" when the source couldn't be reached. Shared by
 * GET /dayrange and the server-side check of edited trades (edit-check.ts). Inputs must be valid.
 */
export async function lookupDayRange(symbol: string, date: string, f: typeof fetch, now: number): Promise<{ low: number; high: number } | null | "unavailable"> {
  const day = Date.parse(`${date}T12:00:00Z`);
  const key = `${symbol}:${date}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.range;
  let range: { low: number; high: number } | null;
  try {
    const p1 = Math.floor(day / 1000) - 2 * 86_400;
    const p2 = Math.floor(day / 1000) + 2 * 86_400;
    const res = await f(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${p1}&period2=${p2}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SentiaPilot/1.0)", Accept: "application/json" },
    });
    if (res.status === 404) range = null;
    else if (!res.ok) return "unavailable";
    else range = parseDayRange(await res.json(), date);
  } catch {
    return "unavailable";
  }
  cache.set(key, { at: now, range });
  return range;
}

/** Is `date` a YYYY-MM-DD the day-range source can be asked about (not in the future, within 5 years)? */
export function validRangeDate(date: string, now: number): boolean {
  const day = Date.parse(`${date}T12:00:00Z`);
  if (!DATE_RE.test(date) || Number.isNaN(day)) return false;
  return !(day > now + 86_400_000 || now - day > 5 * 365 * 86_400_000);
}

export async function handleDayRangeRoute(url: URL, ip: string, f: typeof fetch, now: number): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!limiter.check(ip, now).ok) return { status: 429, body: { error: "Too many requests." } };
  const symbol = (url.searchParams.get("symbol") ?? "").trim().toUpperCase();
  const date = (url.searchParams.get("date") ?? "").trim();
  if (!QUOTABLE_SYMBOL_RE.test(symbol)) return { status: 400, body: { error: "Invalid symbol." } };
  const day = Date.parse(`${date}T12:00:00Z`);
  if (!DATE_RE.test(date) || Number.isNaN(day)) return { status: 400, body: { error: "Invalid date." } };
  if (!validRangeDate(date, now)) return { status: 400, body: { error: "Date out of range." } };
  const range = await lookupDayRange(symbol, date, f, now);
  if (range === "unavailable") return { status: 502, body: { error: "Price data is unavailable right now." } };
  if (!range) return { status: 404, body: { error: "No price data for that day." } };
  return { status: 200, body: { symbol, date, low: range.low, high: range.high } };
}
