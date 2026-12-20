// Real quotes from the Sentia API (/quote on the Cloudflare Worker). Pure parsing
// is separated from the network call so it can be unit-tested.
import { apiConfigured, apiUrl } from "./api-config";
import type { Quote } from "./types";
import { isValidSymbol, normalizeSymbol } from "./validation";

export type WorkerMarketState = "open" | "closed" | "pre" | "post";

export type LiveSnapshot = {
  quotes: Quote[];
  /** Symbols the API could not price. They get NO price (never a simulated one). */
  missing: string[];
  marketState: WorkerMarketState;
  asOf: string;
};

const MARKET_STATES: WorkerMarketState[] = ["open", "closed", "pre", "post"];
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Validate the API's JSON. Anything malformed is dropped rather than guessed at. */
export function parseQuoteResponse(body: unknown, requested: string[]): LiveSnapshot | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { quotes?: unknown; marketState?: unknown; asOf?: unknown };
  if (!Array.isArray(b.quotes)) return null;
  const quotes: Quote[] = [];
  for (const raw of b.quotes) {
    if (!raw || typeof raw !== "object") continue;
    const q = raw as Record<string, unknown>;
    const symbol = typeof q.symbol === "string" ? normalizeSymbol(q.symbol) : "";
    const price = Number(q.price);
    const prev = Number(q.previousClose);
    const ts = typeof q.timestamp === "string" && !Number.isNaN(Date.parse(q.timestamp)) ? q.timestamp : undefined;
    if (!isValidSymbol(symbol) || !(price > 0) || !(prev > 0) || !Number.isFinite(price) || !ts) continue;
    const changePercent = Number.isFinite(Number(q.changePercent)) ? round2(Number(q.changePercent)) : round2(((price - prev) / prev) * 100);
    quotes.push({
      symbol,
      price: round2(price),
      previousClose: round2(prev),
      change: Number.isFinite(Number(q.change)) ? round2(Number(q.change)) : round2(price - prev),
      changePercent,
      source: q.delayed === true ? "delayed" : "live",
      asOf: ts,
      provider: typeof q.source === "string" ? q.source.slice(0, 20) : undefined,
    });
  }
  const got = new Set(quotes.map((q) => q.symbol));
  const marketState = MARKET_STATES.includes(b.marketState as WorkerMarketState) ? (b.marketState as WorkerMarketState) : "closed";
  return {
    quotes,
    missing: requested.map(normalizeSymbol).filter((s) => !got.has(s)),
    marketState,
    asOf: typeof b.asOf === "string" ? b.asOf : new Date().toISOString(),
  };
}

const CHUNK = 25;
const MAX_LIVE_SYMBOLS = 100;

/** Fetch real quotes (in chunks of 25). Throws when the API is unreachable or returns nothing usable. */
export async function fetchLiveQuotes(symbols: string[], signal?: AbortSignal): Promise<LiveSnapshot> {
  if (!apiConfigured()) throw new Error("No live price service configured.");
  const list = symbols.slice(0, MAX_LIVE_SYMBOLS);
  const chunks: string[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) chunks.push(list.slice(i, i + CHUNK));
  const parts = await Promise.all(
    chunks.map(async (chunk) => {
      const res = await fetch(apiUrl(`/quote?symbols=${encodeURIComponent(chunk.join(","))}`), {
        cache: "no-store",
        signal: signal ?? AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Live price service responded ${res.status}.`);
      const parsed = parseQuoteResponse(await res.json(), chunk);
      if (!parsed) throw new Error("Live price service sent an unreadable response.");
      return parsed;
    }),
  );
  const quotes = parts.flatMap((p) => p.quotes);
  if (quotes.length === 0) throw new Error("Live price service returned no prices.");
  return {
    quotes,
    missing: parts.flatMap((p) => p.missing),
    marketState: parts[0]?.marketState ?? "closed",
    asOf: parts[0]?.asOf ?? new Date().toISOString(),
  };
}

/** "3:42 PM ET" — quote times are always shown on the New York clock. */
export function formatAsOfET(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const sameDay =
    d.toLocaleDateString("en-US", { timeZone: "America/New_York" }) === new Date().toLocaleDateString("en-US", { timeZone: "America/New_York" });
  if (sameDay) return `${time} ET`;
  const day = d.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
  return `${day}, ${time} ET`;
}

/** Short label for the whole price feed: real prices traded with play money, or simulated demo prices. */
export const REAL_PRICE_LABEL = "Real price · play money";

export type QuoteBadgeKind = "live" | "delayed" | "demo";

export function quoteBadge(q: Pick<Quote, "source" | "asOf" | "provider"> | undefined): { kind: QuoteBadgeKind; label: string; detail: string; when: string } {
  if (!q || q.source === "demo") {
    return { kind: "demo", label: "Demo", detail: "Simulated price for practice — not real market data.", when: "" };
  }
  const when = formatAsOfET(q.asOf);
  const via = q.provider ? ` via ${q.provider === "finnhub" ? "Finnhub" : q.provider === "yahoo" ? "Yahoo Finance" : q.provider}` : "";
  if (q.source === "delayed") {
    return {
      kind: "delayed",
      label: "Real price · delayed",
      detail: `Real market price${via}, may lag the market; simulated trades with play money${when ? `. As of ${when}` : ""}.`,
      when,
    };
  }
  return {
    kind: "live",
    label: "Real price",
    detail: `Real market price${via}, simulated trades with play money${when ? `. As of ${when}` : ""}.`,
    when,
  };
}

// ---- last-known prices on this device ---------------------------------------------------------
// Opening the app shows the prices from the last visit at once (labelled delayed, with their time),
// then the live refresh replaces them. Orders, alerts and snapshots never run on these saved prices.

export const QUOTE_CACHE_KEY = "sentia.lastQuotes.v1";
/** Saved prices older than this are not shown (a long weekend plus a holiday). */
export const QUOTE_CACHE_MAX_AGE_MS = 4 * 86_400_000;
const QUOTE_CACHE_MAX_SYMBOLS = 150;

type CachedQuotes = { v: 1; savedAt: number; marketState: WorkerMarketState; asOf: string; quotes: Quote[] };

function storageOrNull(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Remember the newest real prices (merged with older saved ones, newest first). */
export function saveQuoteCache(snapshot: LiveSnapshot, now: number = Date.now(), storage: Storage | null = storageOrNull()): void {
  if (!storage || snapshot.quotes.length === 0) return;
  try {
    const prev = readQuoteCacheRaw(storage);
    const fresh = new Set(snapshot.quotes.map((q) => q.symbol));
    const quotes = [...snapshot.quotes.filter((q) => q.source !== "demo"), ...(prev?.quotes ?? []).filter((q) => !fresh.has(q.symbol))].slice(0, QUOTE_CACHE_MAX_SYMBOLS);
    const body: CachedQuotes = { v: 1, savedAt: now, marketState: snapshot.marketState, asOf: snapshot.asOf, quotes };
    storage.setItem(QUOTE_CACHE_KEY, JSON.stringify(body));
  } catch {
    // storage full or blocked: the app simply waits for the live refresh
  }
}

function readQuoteCacheRaw(storage: Storage): CachedQuotes | null {
  try {
    const raw = storage.getItem(QUOTE_CACHE_KEY);
    if (!raw) return null;
    const body = JSON.parse(raw) as CachedQuotes;
    return body && body.v === 1 && Array.isArray(body.quotes) && typeof body.savedAt === "number" ? body : null;
  } catch {
    return null;
  }
}

/** Saved real prices for instant display, every one labelled delayed. Null when none or too old. */
export function loadQuoteCache(now: number = Date.now(), storage: Storage | null = storageOrNull()): LiveSnapshot | null {
  if (!storage) return null;
  const body = readQuoteCacheRaw(storage);
  if (!body || now - body.savedAt > QUOTE_CACHE_MAX_AGE_MS || now < body.savedAt - 60_000) return null;
  // Re-validate exactly like an API answer, then mark every price as not live.
  const parsed = parseQuoteResponse(
    {
      quotes: body.quotes.map((q) => ({ symbol: q.symbol, price: q.price, previousClose: q.previousClose, change: q.change, changePercent: q.changePercent, timestamp: q.asOf, source: q.provider, delayed: true })),
      marketState: body.marketState,
      asOf: body.asOf,
    },
    [],
  );
  if (!parsed || parsed.quotes.length === 0) return null;
  return parsed;
}

/** Shown when the live price service has no data for a ticker (delisted, OTC-only, or a typo). */
export function noLivePriceMessage(symbol: string): string {
  return `No live price for ${symbol}. It may be delisted or only trade over-the-counter, which Sentia doesn't cover. Try a stock listed on NYSE or Nasdaq.`;
}

