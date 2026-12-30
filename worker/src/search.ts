// /search?q= — ticker lookup for the app's autocomplete, via Finnhub's symbol search.
// Needs FINNHUB_API_KEY (503 otherwise, and the app quietly stays on its local list).
// Results are US-listed stocks/ETFs only, cached in memory for 10 minutes per query.
// With a price check, a suggestion is only offered when Sentia can price it (delisted and
// OTC-only tickers have no data from Finnhub or Yahoo, so they are dropped).
import type { Env } from "./env";
import { finnhubAllowed, isKnownUnpriceable, noteFinnhubRateLimited } from "./quote";
import { aliasSymbols, normalizeQuery } from "./symbol-aliases";
import { SEARCH_QUERY_RE } from "./limits";

/** Checks which symbols have a real price right now (uses the shared quote cache). */
export type PriceCheck = (symbols: string[]) => Promise<Set<string>>;
/** Suggestions are checked against the quote service; only this many are offered. */
export const MAX_VERIFIED_RESULTS = 6;

/** `tag`: "ADR" or "ETF" when Finnhub says so (shown next to the name). */
export type SearchResult = { symbol: string; name: string; tag?: string };

// Share classes like BRK.B keep a one-letter suffix; foreign listings (AAPL.MX, SHOP.TO) are dropped.
const SYMBOL_RE = /^[A-Z][A-Z0-9]{0,5}([.-][A-Z])?$/;
const QUERY_RE = SEARCH_QUERY_RE;
const TYPES = new Set(["common stock", "etp", "etf", "adr", "reit"]);
const TTL_MS = 10 * 60_000;
/** Dec 29, 2026: finished searches are also kept in KV for a day (names and tickers rarely change). */
export const SEARCH_KV_TTL_S = 24 * 60 * 60;
const KV_PREFIX = "search:v2:";
/** At most this many Finnhub calls per search (the query, then "coca-cola" / "cocacola" style retries). */
export const MAX_FINNHUB_TRIES = 3;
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
    const tag = type === "adr" || /\bADR\b/i.test(name) ? "ADR" : type === "etp" || type === "etf" ? "ETF" : "";
    out.push(tag ? { symbol, name, tag } : { symbol, name });
    if (out.length >= 10) break;
  }
  return out;
}

export function clearSearchCache() {
  cache.clear();
  kvWrites = { day: "", count: 0 };
}

/** Other spellings to try when Finnhub finds nothing: "coca cola" → "coca-cola", "cocacola", then "coca". */
export function fallbackQueries(q: string): string[] {
  const n = normalizeQuery(q);
  const out: string[] = [];
  const add = (v: string) => {
    if (v && v.length >= 2 && v.toLowerCase() !== q.toLowerCase() && !out.includes(v) && QUERY_RE.test(v)) out.push(v);
  };
  if (n.includes(" ")) {
    add(n.replace(/ /g, "-"));
    add(n.replace(/ /g, ""));
    const first = n.split(" ")[0] ?? "";
    if (first.length >= 3) add(first);
  } else if (n !== q.toLowerCase()) add(n);
  return out.slice(0, MAX_FINNHUB_TRIES - 1);
}

async function kvGet(env: Env, key: string): Promise<SearchResult[] | null> {
  if (!env.SENTIA_KV) return null;
  try {
    const v = (await env.SENTIA_KV.get(KV_PREFIX + key, "json")) as unknown;
    return Array.isArray(v) ? (v as SearchResult[]) : null;
  } catch {
    return null;
  }
}

/** Workers Free allows 1,000 KV writes a day for everything: search writes at most this many per isolate-day. */
export const SEARCH_KV_WRITES_PER_DAY = 150;
let kvWrites = { day: "", count: 0 };

async function kvPut(env: Env, key: string, results: SearchResult[], now: number): Promise<void> {
  // Only finished-looking queries with answers (typeahead sends every prefix; those stay in memory).
  if (!env.SENTIA_KV || key.length < 3 || !results.length) return;
  const day = new Date(now).toISOString().slice(0, 10);
  if (kvWrites.day !== day) kvWrites = { day, count: 0 };
  if (kvWrites.count >= SEARCH_KV_WRITES_PER_DAY) return;
  kvWrites.count += 1;
  try {
    await env.SENTIA_KV.put(KV_PREFIX + key, JSON.stringify(results), { expirationTtl: SEARCH_KV_TTL_S });
  } catch {
    /* KV write limits: the memory cache still helps */
  }
}

export async function searchSymbols(
  q: string,
  env: Env,
  f: typeof fetch = fetch,
  now: number = Date.now(),
  priceCheck?: PriceCheck,
): Promise<SearchResult[] | null> {
  if (!env.FINNHUB_API_KEY) return null;
  const key = normalizeQuery(q) || q.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.results;
  const stored = await kvGet(env, key);
  if (stored) {
    if (cache.size > 1000) cache.clear();
    cache.set(key, { results: stored, expires: now + TTL_MS });
    return stored;
  }
  // Common names first ("google" → GOOGL, GOOG; "BP oil" → BP), then what Finnhub finds.
  const aliases: SearchResult[] = aliasSymbols(q).map((symbol) => ({ symbol, name: symbol }));
  let found: SearchResult[] = [];
  let complete = true; // false when a 429 / outage cut the search short (then nothing is cached)
  for (const attempt of [q, ...fallbackQueries(q)]) {
    if (!finnhubAllowed(now)) {
      complete = false;
      break;
    }
    let res: Response;
    try {
      res = await f(`https://finnhub.io/api/v1/search?q=${encodeURIComponent(attempt)}&exchange=US`, {
        headers: { "X-Finnhub-Token": env.FINNHUB_API_KEY },
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      complete = false;
      break;
    }
    if (res.status === 429) noteFinnhubRateLimited(now);
    if (!res.ok) {
      complete = false;
      break;
    }
    try {
      found = cleanResults(await res.json());
    } catch {
      complete = false; // bad body: answer what we have, cache nothing
      break;
    }
    if (found.length) break;
  }
  const merged: SearchResult[] = [];
  for (const r of [...aliases, ...found]) {
    const prev = merged.findIndex((m) => m.symbol === r.symbol);
    if (prev >= 0) {
      // Alias rows take Finnhub's name and tag.
      const m = merged[prev];
      if (m && m.name === m.symbol) merged[prev] = r;
      continue;
    }
    merged.push(r);
  }
  let results = merged.filter((r) => !isKnownUnpriceable(r.symbol, now));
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
  if (!complete) return results;
  if (cache.size > 1000) cache.clear();
  cache.set(key, { results, expires: now + TTL_MS });
  await kvPut(env, key, results, now);
  return results;
}
