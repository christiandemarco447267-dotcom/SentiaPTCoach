// /search?q= — ticker lookup for the app's autocomplete, via Finnhub's symbol search.
// Needs FINNHUB_API_KEY (503 otherwise, and the app quietly stays on its local list).
// Results are US-listed stocks/ETFs only, cached in memory for 10 minutes per query.
// With a price check, a suggestion is only offered when Sentia can price it (delisted and
// OTC-only tickers have no data from Finnhub or Yahoo, so they are dropped).
import type { Env } from "./env";
import { finnhubAllowed, isKnownUnpriceable, noteFinnhubRateLimited } from "./quote";
import { SEARCH_QUERY_RE } from "./limits";

/** Checks which symbols have a real price right now (uses the shared quote cache). */
export type PriceCheck = (symbols: string[]) => Promise<Set<string>>;
/** Suggestions are checked against the quote service; only this many are offered. */
export const MAX_VERIFIED_RESULTS = 6;

export type SearchResult = { symbol: string; name: string };

// Share classes like BRK.B keep a one-letter suffix; foreign listings (AAPL.MX, SHOP.TO) are dropped.
const SYMBOL_RE = /^[A-Z][A-Z0-9]{0,5}([.-][A-Z])?$/;
const QUERY_RE = SEARCH_QUERY_RE;
const TYPES = new Set(["common stock", "etp", "etf", "adr", "reit"]);
const TTL_MS = 10 * 60_000;
const cache = new Map<string, { results: SearchResult[]; expires: number }>();

export function parseQuery(raw: string | null): { q: string } | { error: string } {
  const q = (raw ?? "").trim();
  if (q.length < 1) return { error: "Pass ?q=apple" };
  if (!QUERY_RE.test(q)) return { error: "Search with letters, numbers and spaces (max 30)." };
  return { q };
}

/** Keep clean US tickers with a name; at most 10. */
export function cleanResults(body: unknown): SearchResult[] {
  if (!body || typeof body !== "object") return [];
  const result = (body as { result?: unknown }).result;
  if (!Array.isArray(result)) return [];
  const out: SearchResult[] = [];
  for (const r of result) {
    if (!r || typeof r !== "object") continue;
    const row = r as { symbol?: unknown; displaySymbol?: unknown; description?: unknown; type?: unknown };
    const symbol = String(row.displaySymbol ?? row.symbol ?? "").toUpperCase();
    const type = String(row.type ?? "").toLowerCase();
    if (!SYMBOL_RE.test(symbol) || (type && !TYPES.has(type))) continue;
    if (out.some((o) => o.symbol === symbol)) continue;
    const name = String(row.description ?? "").trim().slice(0, 80) || symbol;
    out.push({ symbol, name });
    if (out.length >= 10) break;
  }
  return out;
}

export function clearSearchCache() {
  cache.clear();
}

export async function searchSymbols(
  q: string,
  env: Env,
  f: typeof fetch = fetch,
  now: number = Date.now(),
  priceCheck?: PriceCheck,
): Promise<SearchResult[] | null> {
  if (!env.FINNHUB_API_KEY) return null;
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.results;
  if (!finnhubAllowed(now)) return [];
  // Dec 29, 2026 scan: a 429 here now pauses every Finnhub caller for a minute (like quotes and company data),
  // and a timeout or bad body answers "no results" instead of a 500.
  let raw: unknown;
  try {
    const res = await f(`https://finnhub.io/api/v1/search?q=${encodeURIComponent(q)}&exchange=US`, {
      headers: { "X-Finnhub-Token": env.FINNHUB_API_KEY },
      signal: AbortSignal.timeout(4000),
    });
    if (res.status === 429) noteFinnhubRateLimited(now);
    if (!res.ok) return [];
    raw = await res.json();
  } catch {
    return [];
  }
  let results = cleanResults(raw).filter((r) => !isKnownUnpriceable(r.symbol, now));
  if (priceCheck && results.length) {
    const candidates = results.slice(0, MAX_VERIFIED_RESULTS);
    let priced: Set<string> | null = null;
    try {
      priced = await priceCheck(candidates.map((r) => r.symbol));
    } catch {
      priced = null;
    }
    // If the check itself failed (outage), offer nothing rather than unpriceable guesses; don't cache that.
    if (!priced) return [];
    results = candidates.filter((r) => priced.has(r.symbol));
  }
  if (cache.size > 1000) cache.clear();
  cache.set(key, { results, expires: now + TTL_MS });
  return results;
}
