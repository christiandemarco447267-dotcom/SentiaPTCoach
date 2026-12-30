// Stock news (Dec 29, 2026): headlines for the user's own stocks, plus a small "Market today" list for
// people who hold nothing yet.
//
// Source: Finnhub /company-news (per symbol, last 7 days) and /news?category=general, with the Worker's
// FINNHUB_API_KEY. Only the headline, the publisher's name, the publish time, the link and Finnhub's short
// summary (capped) are returned: never article text, never images (the site's CSP stays as it is).
// Links must be https; empty/duplicate/garbled items are dropped. Note: Finnhub's free key is for
// non-commercial use; a commercial data license is needed before paid reliance.
//
// Caching (Workers Free friendly): memory per instance, then KV, 15 minutes per symbol (and for the market
// list). When Finnhub is rate limited, cooling down after a 429 (shared with quotes/company data), or out of
// this request's call budget, the last cached list (≤ 24 h old) is served and marked stale; symbols with
// nothing cached come back in `pending` so the app can ask again later.
import type { Env } from "./env";
import { finnhubAllowed, finnhubCoolingDown, noteFinnhubRateLimited } from "./quote";

type Fetcher = typeof fetch;

export const NEWS_SOURCE = "Finnhub";
export const NEWS_FRESH_MS = 15 * 60_000;
export const NEWS_STALE_MS = 24 * 3_600_000;
/** How far back company news is asked for (days), and the oldest item kept. */
export const NEWS_LOOKBACK_DAYS = 7;
/** Items kept per symbol in the cache, and the most a response returns per symbol / in total. */
export const NEWS_KEEP = 10;
export const NEWS_PER_MAX = 5;
export const NEWS_LIMIT_MAX = 40;
export const MARKET_KEEP = 10;
/** Symbols one request may ask about, and how many of them may go to Finnhub (the rest: cache or pending). */
export const NEWS_MAX_SYMBOLS = 20;
export const NEWS_CALL_BUDGET = 8;
/** Calls per minute kept free for live quotes (same idea as company data). */
export const NEWS_QUOTE_RESERVE = 10;
export const SUMMARY_MAX = 240;
export const HEADLINE_MAX = 200;

export type NewsItem = {
  id: string;
  /** The stock it was asked for; null for market news. */
  symbol: string | null;
  headline: string;
  summary: string;
  source: string;
  url: string;
  /** ISO time it was published. */
  publishedAt: string;
  /** The same time on New York's clock, e.g. "Dec 29, 3:41 PM ET". */
  et: string;
};

type CacheEntry = { at: number; items: NewsItem[] };

const SYMBOL_RE = /^[A-Z][A-Z0-9.\-]{0,11}$/;

/** "MSFT, bp ,wmt" → ["MSFT","BP","WMT"] (valid, unique, ≤ NEWS_MAX_SYMBOLS). */
export function parseNewsSymbols(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const s = part.trim().toUpperCase();
    if (SYMBOL_RE.test(s) && !out.includes(s)) out.push(s);
    if (out.length >= NEWS_MAX_SYMBOLS) break;
  }
  return out;
}

const NY_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

export function etLabel(ms: number): string {
  return `${NY_FMT.format(new Date(ms))} ET`;
}
function nyDay(ms: number): string {
  return NY_DATE.format(new Date(ms));
}

/** Plain text: no tags, entities for the common few, no control characters, single spaces. */
export function plainText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  let s = v
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    // &amp; last, so "&amp;lt;" stays "&lt;" (no double unescaping). Shown as text by React either way.
    .replace(/&amp;/gi, "&");
  s = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) s = `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
  return s;
}

/** Only https links with a host; anything else is dropped. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const headlineKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Finnhub's list → clean items, newest first, deduplicated by link and by headline, ≤ `keep`.
 * Drops: no/short headline, non-https link, missing or future time (> 1 h ahead), older than the lookback.
 */
export function cleanNews(body: unknown, symbol: string | null, now: number, keep = NEWS_KEEP): NewsItem[] {
  if (!Array.isArray(body)) return [];
  const oldest = now - NEWS_LOOKBACK_DAYS * 86_400_000;
  const seenUrl = new Set<string>();
  const seenHead = new Set<string>();
  const rows: NewsItem[] = [];
  for (const raw of body) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const headline = plainText(r.headline, HEADLINE_MAX);
    if (headline.length < 8) continue;
    const url = safeUrl(r.url);
    if (!url) continue;
    const sec = typeof r.datetime === "number" && Number.isFinite(r.datetime) ? r.datetime : NaN;
    const ms = sec * 1000;
    if (!Number.isFinite(ms) || ms <= 0 || ms > now + 3_600_000 || ms < oldest) continue;
    const hk = headlineKey(headline);
    if (!hk || seenUrl.has(url) || seenHead.has(hk)) continue;
    seenUrl.add(url);
    seenHead.add(hk);
    let source = plainText(r.source, 60);
    if (!source) source = new URL(url).hostname.replace(/^www\./, "");
    let summary = plainText(r.summary, SUMMARY_MAX);
    if (headlineKey(summary) === hk) summary = "";
    const id = typeof r.id === "number" && Number.isFinite(r.id) ? String(r.id) : hk.slice(0, 40);
    rows.push({ id: `${symbol ?? "mkt"}:${id}`, symbol, headline, summary, source, url, publishedAt: new Date(ms).toISOString(), et: etLabel(ms) });
  }
  rows.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return rows.slice(0, keep);
}

/** Merge several symbols' lists into one newest-first list (an article on two of them shows once). */
export function mergeNews(lists: NewsItem[][], limit: number): NewsItem[] {
  const all = lists.flat().sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const it of all) {
    const k = it.url;
    const hk = headlineKey(it.headline);
    if (seen.has(k) || seen.has(hk)) continue;
    seen.add(k);
    seen.add(hk);
    out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

// ---- cache ----------------------------------------------------------------------------------------

const mem = new Map<string, CacheEntry>();
export function clearNewsCache() {
  mem.clear();
}
const kvKey = (s: string | null) => (s ? `news:v1:${s}` : "news:v1:_market");

async function readCache(env: Env, sym: string | null): Promise<CacheEntry | null> {
  const k = kvKey(sym);
  const m = mem.get(k);
  if (m) return m;
  if (!env.SENTIA_KV) return null;
  try {
    const v = (await env.SENTIA_KV.get(k, "json")) as CacheEntry | null;
    if (v && typeof v.at === "number" && Array.isArray(v.items)) {
      mem.set(k, v);
      return v;
    }
  } catch {
    // a KV miss only costs a refetch
  }
  return null;
}
async function writeCache(env: Env, sym: string | null, entry: CacheEntry): Promise<void> {
  const k = kvKey(sym);
  mem.set(k, entry);
  if (mem.size > 500) mem.delete(mem.keys().next().value as string);
  if (!env.SENTIA_KV) return;
  try {
    await env.SENTIA_KV.put(k, JSON.stringify(entry), { expirationTtl: 2 * 86_400 });
  } catch {
    // ignore
  }
}

type Budget = { left: number; limited: boolean };

class NewsLimited extends Error {}

async function finnhubNews(path: string, env: Env, f: Fetcher, now: number, budget: Budget): Promise<unknown> {
  const key = env.FINNHUB_API_KEY;
  if (!key) throw new Error("no key");
  if (budget.limited || budget.left <= 0 || finnhubCoolingDown(now) || !finnhubAllowed(now, NEWS_QUOTE_RESERVE)) {
    budget.limited = true;
    throw new NewsLimited("budget");
  }
  budget.left -= 1;
  const res = await f(`https://finnhub.io/api/v1${path}`, { headers: { "X-Finnhub-Token": key }, signal: AbortSignal.timeout(5000) });
  if (res.status === 429) {
    noteFinnhubRateLimited(now);
    budget.limited = true;
    throw new NewsLimited("429");
  }
  if (!res.ok) throw new Error(`finnhub ${res.status}`);
  return res.json();
}

type One = { items: NewsItem[]; stale: boolean; pending: boolean };

async function newsFor(sym: string | null, env: Env, f: Fetcher, now: number, budget: Budget): Promise<One> {
  const cached = await readCache(env, sym);
  if (cached && now - cached.at < NEWS_FRESH_MS) return { items: cached.items, stale: false, pending: false };
  try {
    const path = sym
      ? `/company-news?symbol=${encodeURIComponent(sym)}&from=${nyDay(now - NEWS_LOOKBACK_DAYS * 86_400_000)}&to=${nyDay(now)}`
      : "/news?category=general";
    const items = cleanNews(await finnhubNews(path, env, f, now, budget), sym, now, sym ? NEWS_KEEP : MARKET_KEEP);
    await writeCache(env, sym, { at: now, items });
    return { items, stale: false, pending: false };
  } catch {
    if (cached && now - cached.at < NEWS_STALE_MS) return { items: cached.items, stale: true, pending: false };
    return { items: [], stale: false, pending: true };
  }
}

export type NewsAnswer = {
  items: NewsItem[];
  bySymbol: Record<string, NewsItem[]>;
  market: boolean;
  pending: string[];
  stale: string[];
  asOf: string;
  source: string;
};

/**
 * Headlines for `symbols` (newest first across them, ≤ limit; ≤ per for each), or the market list when
 * there are no symbols. Never throws: a symbol it couldn't get comes back in `pending`.
 */
export async function getNews(symbols: string[], env: Env, f: Fetcher, now: number, opts: { limit?: number; per?: number } = {}): Promise<NewsAnswer> {
  const limit = Math.min(Math.max(1, opts.limit ?? 20), NEWS_LIMIT_MAX);
  const per = Math.min(Math.max(1, opts.per ?? 3), NEWS_PER_MAX);
  const budget: Budget = { left: NEWS_CALL_BUDGET, limited: false };
  const asOf = new Date(now).toISOString();
  if (symbols.length === 0) {
    const m = await newsFor(null, env, f, now, budget);
    return { items: m.items.slice(0, Math.min(limit, MARKET_KEEP)), bySymbol: {}, market: true, pending: m.pending ? ["market"] : [], stale: m.stale ? ["market"] : [], asOf, source: NEWS_SOURCE };
  }
  const results = await Promise.all(symbols.map((s) => newsFor(s, env, f, now, budget)));
  const bySymbol: Record<string, NewsItem[]> = {};
  const pending: string[] = [];
  const stale: string[] = [];
  symbols.forEach((s, i) => {
    const r = results[i];
    if (!r) return;
    bySymbol[s] = r.items.slice(0, per);
    if (r.pending) pending.push(s);
    if (r.stale) stale.push(s);
  });
  return { items: mergeNews(results.map((r) => r.items), limit), bySymbol, market: false, pending, stale, asOf, source: NEWS_SOURCE };
}
