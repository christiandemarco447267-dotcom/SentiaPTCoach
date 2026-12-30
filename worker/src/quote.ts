// /quote — real market quotes. Finnhub first (when a key is configured), then
// Yahoo Finance's public chart API as a fallback. A symbol neither source can
// price is reported in `errors`; it is NEVER filled with a made-up number.
import type { Env } from "./env";
import { sessionFromClock } from "./market-calendar";
import { LIMITS, QUOTABLE_SYMBOL_RE } from "./limits";

export type MarketState = "open" | "closed" | "pre" | "post";

export type LiveQuote = {
  symbol: string;
  price: number;
  change: number;
  changePercent: number;
  previousClose: number;
  /** When the provider says this price was set (ISO, UTC). */
  timestamp: string;
  source: "finnhub" | "yahoo";
  /** True when the price may lag the market (fallback source, or stale during market hours). */
  delayed: boolean;
};

export type QuoteResponse = {
  quotes: LiveQuote[];
  errors: { symbol: string; error: string }[];
  marketState: MarketState;
  marketStateSource: "finnhub" | "clock";
  /**
   * How the main price source did for the prices in this answer (F25), so the app never shows backup
   * or last-known prices as if everything were healthy: "ok" = every price came from Finnhub,
   * "partial" = some came from the backup (Yahoo) or were last-known, "down" = none did,
   * "off" = no Finnhub key configured (Yahoo only).
   */
  primary: PrimaryStatus;
  /** How many prices in this answer came from the backup source or were last-known (delayed). */
  fallback: number;
  asOf: string;
};

export type PrimaryStatus = "ok" | "partial" | "down" | "off";

/** Summarize where an answer's prices came from (pure; tested). */
export function primaryStatus(quotes: readonly Pick<LiveQuote, "symbol" | "source">[], lastKnown: ReadonlySet<string>, finnhubConfigured: boolean): { primary: PrimaryStatus; fallback: number } {
  const fallback = quotes.filter((q) => q.source !== "finnhub" || lastKnown.has(q.symbol)).length;
  if (!finnhubConfigured) return { primary: "off", fallback };
  if (quotes.length === 0) return { primary: "ok", fallback: 0 };
  if (fallback === 0) return { primary: "ok", fallback };
  return { primary: fallback === quotes.length ? "down" : "partial", fallback };
}

export const MAX_SYMBOLS = LIMITS.quoteBatchMax;
const SYMBOL_RE = QUOTABLE_SYMBOL_RE;
/** A live-market quote older than this is labelled delayed. */
const STALE_MS = 20 * 60_000;

/**
 * Parse ?symbols=. A ticker the service can't quote (e.g. seven letters) is returned in `invalid` and
 * reported per symbol, instead of failing the request for every other symbol in it.
 */
export function parseSymbols(raw: string | null, env: Env): { symbols: string[]; invalid: string[] } | { error: string } {
  if (!raw) return { error: "Pass ?symbols=AAPL,MSFT" };
  if (raw.length > 400) return { error: "Too many symbols." };
  const allow = (env.SYMBOL_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const out: string[] = [];
  const invalid: string[] = [];
  for (const part of raw.split(",")) {
    const symbol = part.trim().toUpperCase();
    if (!symbol) continue;
    if (!SYMBOL_RE.test(symbol)) {
      const shown = symbol.slice(0, 12);
      if (!invalid.includes(shown)) invalid.push(shown);
      continue;
    }
    if (allow.length && !allow.includes(symbol)) return { error: `Symbol not allowed: ${symbol}` };
    if (!out.includes(symbol)) out.push(symbol);
  }
  // Nothing quotable at all is still a bad request.
  if (out.length === 0) return { error: invalid.length ? `Invalid symbol: ${invalid[0]}` : "Pass ?symbols=AAPL,MSFT" };
  if (out.length + invalid.length > MAX_SYMBOLS) return { error: `At most ${MAX_SYMBOLS} symbols per request.` };
  return { symbols: out, invalid };
}

const round = (v: number, d = 2) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;

/** US regular-session state from the New York clock (weekends, market holidays and 1 PM early closes). */
export function clockMarketState(now: Date = new Date()): MarketState {
  return sessionFromClock(now);
}

export function isDelayed(source: LiveQuote["source"], timestampMs: number, state: MarketState, now: number): boolean {
  if (source === "yahoo") return true;
  return state === "open" && now - timestampMs > STALE_MS;
}

type Fetcher = typeof fetch;

export async function finnhubQuote(symbol: string, key: string, f: Fetcher, state: MarketState, now: number): Promise<LiveQuote> {
  const res = await f(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}`, {
    headers: { "X-Finnhub-Token": key },
    signal: AbortSignal.timeout(4000),
  });
  if (res.status === 429) finnhubBackoffUntil = now + 60_000;
  if (!res.ok) throw new Error(`finnhub ${res.status}`);
  const d = (await res.json()) as { c?: number; d?: number; dp?: number; pc?: number; t?: number };
  // Finnhub answers unknown symbols with zeros rather than an error.
  if (!d.c || !d.pc || !d.t) throw new Error("finnhub: no data");
  const ts = d.t * 1000;
  return {
    symbol,
    price: round(d.c),
    previousClose: round(d.pc),
    change: round(d.d ?? d.c - d.pc),
    changePercent: round(d.dp ?? ((d.c - d.pc) / d.pc) * 100),
    timestamp: new Date(ts).toISOString(),
    source: "finnhub",
    delayed: isDelayed("finnhub", ts, state, now),
  };
}

export async function yahooQuote(symbol: string, f: Fetcher, state: MarketState, now: number): Promise<LiveQuote> {
  const res = await f(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; SentiaPilot/1.0)", Accept: "application/json" },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`yahoo ${res.status}`);
  const body = (await res.json()) as {
    chart?: { result?: { meta?: { regularMarketPrice?: number; previousClose?: number; chartPreviousClose?: number; regularMarketTime?: number } }[] };
  };
  const meta = body.chart?.result?.[0]?.meta;
  const price = meta?.regularMarketPrice;
  // With range=1d both fields mean the prior session's close; previousClose is preferred when present.
  const prev = meta?.previousClose ?? meta?.chartPreviousClose;
  const t = meta?.regularMarketTime;
  if (!price || !prev || !t) throw new Error("yahoo: no data");
  const ts = t * 1000;
  return {
    symbol,
    price: round(price),
    previousClose: round(prev),
    change: round(price - prev),
    changePercent: round(((price - prev) / prev) * 100),
    timestamp: new Date(ts).toISOString(),
    source: "yahoo",
    delayed: isDelayed("yahoo", ts, state, now),
  };
}

// ---- caching -------------------------------------------------------------------------------
// Two layers, both free of KV writes:
//  1. per Worker instance (in memory), and
//  2. a shared "quote board" in the Cloudflare Cache API (one cache entry per data center, read once
//     and written once per request that had to fetch anything). Every user near that data center
//     shares it, so Finnhub is asked once per symbol per TTL instead of once per visitor.
// The Cache API is a no-op on workers.dev; api.sentiacoach.com (the custom domain) uses it.

type CacheEntry = { quote: LiveQuote; expires: number; fetchedAt: number };
const quoteCache = new Map<string, CacheEntry>();
let stateCache: { state: MarketState; source: "finnhub" | "clock"; expires: number } | null = null;
/** Symbols with no data from any provider, skipped until the time stored (saves Finnhub calls). */
const noData = new Map<string, number>();
export const NO_DATA_TTL_MS = 6 * 3_600_000;

/** True when this symbol recently had no data from Finnhub or Yahoo (delisted, OTC-only or a typo). */
export function isKnownUnpriceable(symbol: string, now: number): boolean {
  return (noData.get(symbol) ?? 0) > now;
}

export function cacheTtlMs(state: MarketState): number {
  return state === "open" ? 15_000 : state === "closed" ? 10 * 60_000 : 60_000;
}

/** How old a last-known price may be and still be shown (labelled delayed) when every source fails. */
export function staleLimitMs(state: MarketState): number {
  return state === "open" ? 30 * 60_000 : 4 * 86_400_000;
}

/** The shared board: last-known quotes for every recently asked symbol, plus the market state. */
export type QuoteBoard = {
  v: 1;
  state?: { state: MarketState; source: "finnhub" | "clock"; expires: number };
  quotes: Record<string, { q: LiveQuote; at: number; exp: number }>;
  /** Symbols neither provider has data for (delisted, OTC-only, typos) → until when to skip them. */
  nodata?: Record<string, number>;
};

/** Where the board lives (Cache API in production; a fake in tests; absent = memory only). */
export type QuoteBoardStore = {
  read(): Promise<QuoteBoard | null>;
  write(board: QuoteBoard): Promise<void>;
};

export const BOARD_MAX_SYMBOLS = 400;
/** How long the board itself stays in the edge cache (entries carry their own freshness). */
export const BOARD_CACHE_SECONDS = 4 * 86_400;
const BOARD_PATH = "/__shared/quote-board-v1";

/** Cache API store keyed on the API's own host (never served to visitors: every request runs the Worker first). */
export function cacheApiBoardStore(origin: string): QuoteBoardStore | undefined {
  const c = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  if (!c) return undefined;
  const key = `${origin}${BOARD_PATH}`;
  return {
    async read() {
      try {
        const res = await c.match(key);
        if (!res) return null;
        const body = (await res.json()) as QuoteBoard;
        return body && body.v === 1 && body.quotes && typeof body.quotes === "object" ? body : null;
      } catch {
        return null;
      }
    },
    async write(board) {
      try {
        await c.put(
          key,
          new Response(JSON.stringify(board), {
            headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${BOARD_CACHE_SECONDS}` },
          }),
        );
      } catch {
        // a failed cache write only costs a future refetch
      }
    },
  };
}

// Finnhub's free plan allows 60 calls/minute. Stay under it per instance, and back
// off for a minute after a 429; Yahoo (labelled Delayed) or the last-known price covers the gap.
export const FINNHUB_PER_MINUTE = 50;
let finnhubWindow = { start: 0, count: 0 };
let finnhubBackoffUntil = 0;

/**
 * `reserve` keeps that many of the minute's calls free for others (Dec 29, 2026): live quotes use 0;
 * company data and sector returns leave room for quotes, and the background fill of the curated list
 * leaves half the minute to everything else.
 */
export function finnhubAllowed(now: number, reserve = 0): boolean {
  if (now < finnhubBackoffUntil) return false;
  if (now - finnhubWindow.start >= 60_000) finnhubWindow = { start: now, count: 0 };
  if (finnhubWindow.count >= FINNHUB_PER_MINUTE - reserve) return false;
  finnhubWindow.count += 1;
  return true;
}

/** Dec 29, 2026: other Finnhub callers (fundamentals.ts) report a 429 here, so every Finnhub path backs off together. */
export function noteFinnhubRateLimited(now: number): void {
  finnhubBackoffUntil = Math.max(finnhubBackoffUntil, now + 60_000);
}

/** True while Finnhub calls are paused after a 429. */
export function finnhubCoolingDown(now: number): boolean {
  return now < finnhubBackoffUntil;
}

export function clearQuoteCache() {
  quoteCache.clear();
  noData.clear();
  stateCache = null;
  finnhubWindow = { start: 0, count: 0 };
  finnhubBackoffUntil = 0;
}

export async function marketState(env: Env, f: Fetcher, now: number): Promise<{ state: MarketState; source: "finnhub" | "clock" }> {
  if (stateCache && stateCache.expires > now) return stateCache;
  let result: { state: MarketState; source: "finnhub" | "clock" } = { state: clockMarketState(new Date(now)), source: "clock" };
  if (env.FINNHUB_API_KEY && now >= finnhubBackoffUntil) {
    try {
      const res = await f("https://finnhub.io/api/v1/stock/market-status?exchange=US", {
        headers: { "X-Finnhub-Token": env.FINNHUB_API_KEY },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 429) finnhubBackoffUntil = now + 60_000;
      if (res.ok) {
        const d = (await res.json()) as { isOpen?: boolean; session?: string | null };
        const session = (d.session ?? "").toLowerCase();
        const state: MarketState = d.isOpen
          ? session.startsWith("pre")
            ? "pre"
            : session.startsWith("post")
              ? "post"
              : "open"
          : "closed";
        result = { state, source: "finnhub" };
      }
    } catch {
      // keep the clock-based answer
    }
  }
  stateCache = { ...result, expires: now + 60_000 };
  return result;
}

export type QuoteCacheStats = { memory: number; shared: number; fetched: number; stale: number };

export type GetQuotesOptions = {
  /** Shared board (Cache API). */
  board?: QuoteBoardStore;
  /** Runs the board write after the response (ctx.waitUntil). Without it the write is awaited. */
  defer?: (p: Promise<unknown>) => void;
};

/** Keep at most BOARD_MAX_SYMBOLS entries, newest first; drop entries too old to ever be shown. */
export function pruneBoard(board: QuoteBoard, now: number): QuoteBoard {
  const entries = Object.entries(board.quotes).filter(([, e]) => e && e.q && now - e.at < staleLimitMs("closed"));
  entries.sort((a, b) => b[1].at - a[1].at);
  const nodata = Object.fromEntries(Object.entries(board.nodata ?? {}).filter(([, until]) => until > now).slice(0, BOARD_MAX_SYMBOLS));
  return { v: 1, state: board.state, quotes: Object.fromEntries(entries.slice(0, BOARD_MAX_SYMBOLS)), nodata };
}

// Each Worker request may make at most 50 outgoing calls on the Free plan (fetch + Cache API).
// Leave room for the board read/write and the market-status call.
const FETCH_BUDGET = 46;

export async function getQuotes(
  symbols: string[],
  env: Env,
  f: Fetcher = fetch,
  now: number = Date.now(),
  opts: GetQuotesOptions = {},
): Promise<QuoteResponse & { cache: QuoteCacheStats }> {
  const stats: QuoteCacheStats = { memory: 0, shared: 0, fetched: 0, stale: 0 };
  const found = new Map<string, LiveQuote>();
  for (const symbol of symbols) {
    const hit = quoteCache.get(symbol);
    if (hit && hit.expires > now) {
      found.set(symbol, hit.quote);
      stats.memory += 1;
    }
  }

  // Shared board: read once, only when memory couldn't answer everything.
  let board: QuoteBoard | null = null;
  const needBoard = found.size < symbols.length || !(stateCache && stateCache.expires > now);
  if (opts.board && needBoard) {
    board = await opts.board.read();
    if (board?.state && board.state.expires > now && !(stateCache && stateCache.expires > now)) {
      stateCache = { ...board.state };
    }
    for (const [sym, until] of Object.entries(board?.nodata ?? {})) if (until > now && !noData.has(sym)) noData.set(sym, until);
    for (const symbol of symbols) {
      if (found.has(symbol)) continue;
      const e = board?.quotes[symbol];
      if (e && e.exp > now && e.q) {
        found.set(symbol, e.q);
        quoteCache.set(symbol, { quote: e.q, expires: e.exp, fetchedAt: e.at });
        stats.shared += 1;
      }
    }
  }

  const { state, source: stateSource } = await marketState(env, f, now);
  const ttl = cacheTtlMs(state);
  const errors: QuoteResponse["errors"] = [];
  const fresh: Record<string, { q: LiveQuote; at: number; exp: number }> = {};
  let budget = FETCH_BUDGET;
  const newNoData: Record<string, number> = {};

  const servedLastKnown = new Set<string>();
  const lastKnown = (symbol: string): LiveQuote | null => {
    const mem = quoteCache.get(symbol);
    const shared = board?.quotes[symbol];
    const at = Math.max(mem?.fetchedAt ?? 0, shared?.at ?? 0);
    const q = mem && mem.fetchedAt >= (shared?.at ?? 0) ? mem.quote : shared?.q;
    if (!q || now - at > staleLimitMs(state)) return null;
    return { ...q, delayed: true };
  };

  await Promise.all(
    symbols.map(async (symbol): Promise<void> => {
      if (found.has(symbol)) return;
      if (isKnownUnpriceable(symbol, now)) {
        errors.push({ symbol, error: "no data (delisted, OTC-only or unknown ticker)" });
        return;
      }
      let lastError = "no provider";
      let providerAnswered = 0;
      if (env.FINNHUB_API_KEY && budget > 0 && finnhubAllowed(now)) {
        budget -= 1;
        try {
          const q = await finnhubQuote(symbol, env.FINNHUB_API_KEY, f, state, now);
          found.set(symbol, q);
          fresh[symbol] = { q, at: now, exp: now + ttl };
          return;
        } catch (e) {
          lastError = e instanceof Error ? e.message : "finnhub failed";
          if (lastError === "finnhub: no data") providerAnswered += 1;
        }
      }
      // Last resort if Yahoo fails too: the last-known price (labelled delayed), never a made-up one.
      const recent = lastKnown(symbol);
      if (budget > 0) {
        budget -= 1;
        try {
          const q = await yahooQuote(symbol, f, state, now);
          found.set(symbol, q);
          fresh[symbol] = { q, at: now, exp: now + ttl };
          return;
        } catch (e) {
          const msg = e instanceof Error ? e.message : "yahoo failed";
          if (msg === "yahoo: no data" || msg === "yahoo 404") providerAnswered += 1;
          lastError = `${lastError}; ${msg}`;
        }
      } else {
        lastError = `${lastError}; request budget used`;
      }
      if (recent) {
        found.set(symbol, recent);
        servedLastKnown.add(symbol);
        stats.stale += 1;
        return;
      }
      // Both providers answered "nothing for this ticker" (not a rate limit or outage): remember it.
      const finnhubTried = Boolean(env.FINNHUB_API_KEY) && lastError.startsWith("finnhub");
      if (providerAnswered >= (finnhubTried ? 2 : 1) && !lastError.includes("429")) {
        noData.set(symbol, now + NO_DATA_TTL_MS);
        newNoData[symbol] = now + NO_DATA_TTL_MS;
      }
      errors.push({ symbol, error: lastError.slice(0, 120) });
    }),
  );

  const freshSymbols = Object.keys(fresh);
  stats.fetched = freshSymbols.length;
  for (const symbol of freshSymbols) {
    const e = fresh[symbol]!;
    quoteCache.set(symbol, { quote: e.q, expires: e.exp, fetchedAt: e.at });
  }
  if (quoteCache.size > 2000) quoteCache.clear();

  // Publish what this request learned to the shared board (one write, after the response when possible).
  if (noData.size > 2000) noData.clear();
  const learnedNoData = Object.keys(newNoData).length > 0;
  if (opts.board && (freshSymbols.length > 0 || learnedNoData || (stateSource === "finnhub" && !(board?.state && board.state.expires > now)))) {
    const merged: QuoteBoard = pruneBoard(
      {
        v: 1,
        state: stateCache ? { ...stateCache } : board?.state,
        quotes: { ...(board?.quotes ?? {}), ...fresh },
        nodata: { ...(board?.nodata ?? {}), ...newNoData },
      },
      now,
    );
    const write = opts.board.write(merged);
    if (opts.defer) opts.defer(write);
    else await write;
  }

  const quotes = symbols.map((s) => found.get(s)).filter((q): q is LiveQuote => Boolean(q));
  return {
    quotes,
    errors,
    marketState: state,
    marketStateSource: stateSource,
    ...primaryStatus(quotes, servedLastKnown, Boolean(env.FINNHUB_API_KEY)),
    asOf: new Date(now).toISOString(),
    cache: stats,
  };
}
