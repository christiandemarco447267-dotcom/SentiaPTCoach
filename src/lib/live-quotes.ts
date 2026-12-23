// Real quotes from the Sentia API (/quote on the Cloudflare Worker). Pure parsing
// is separated from the network call so it can be unit-tested.
import { apiConfigured, apiUrl } from "./api-config";
import type { Quote } from "./types";
import { isValidSymbol, LIMITS, normalizeSymbol, QUOTABLE_SYMBOL_RE } from "./validation";

export type WorkerMarketState = "open" | "closed" | "pre" | "post";

export type LiveSnapshot = {
  quotes: Quote[];
  /** Symbols the API could not price. They get NO price (never a simulated one). */
  missing: string[];
  marketState: WorkerMarketState;
  asOf: string;
  /**
   * How the price service's main source (Finnhub) did for this answer (F25): "ok", "partial" (some
   * prices from the backup source or last-known), "down" (none from the main source) or "off" (no main
   * source configured). Missing from older service versions.
   */
  primary?: PrimaryStatus;
};

export type PrimaryStatus = "ok" | "partial" | "down" | "off";
const PRIMARY_STATES: PrimaryStatus[] = ["ok", "partial", "down", "off"];
const PRIMARY_RANK: Record<PrimaryStatus, number> = { ok: 0, off: 1, partial: 2, down: 3 };

/** The worse of two answers' main-source status (an answer split into groups reports the worst group). */
export function worsePrimary(a: PrimaryStatus | undefined, b: PrimaryStatus | undefined): PrimaryStatus | undefined {
  if (!a) return b;
  if (!b) return a;
  if ((a === "ok" && b === "down") || (a === "down" && b === "ok")) return "partial";
  return PRIMARY_RANK[a] >= PRIMARY_RANK[b] ? a : b;
}

const MARKET_STATES: WorkerMarketState[] = ["open", "closed", "pre", "post"];
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** Validate the API's JSON. Anything malformed is dropped rather than guessed at. */
export function parseQuoteResponse(body: unknown, requested: string[]): LiveSnapshot | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { quotes?: unknown; marketState?: unknown; asOf?: unknown; primary?: unknown };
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
    ...(PRIMARY_STATES.includes(b.primary as PrimaryStatus) ? { primary: b.primary as PrimaryStatus } : {}),
  };
}

const CHUNK = LIMITS.quoteBatchMax;
/**
 * Most symbols one refresh asks for (12 requests of 25, under the price service's 60 requests a minute
 * per visitor at one refresh every 15 s). Enough for the benchmark, every holding (max 200) and a full
 * watchlist (max 50) or the list a screen shows (F14); anything past it is reported as missing, never
 * silently dropped.
 */
export const MAX_LIVE_SYMBOLS = LIMITS.maxLiveSymbols;

/**
 * Tickers the price service accepts (the same rule as worker/src/quote.ts). Saved data allows longer
 * names (validation.ts); those are reported as missing instead of breaking the whole request.
 */
export { QUOTABLE_SYMBOL_RE };

export function isQuotableSymbol(symbol: string): boolean {
  return QUOTABLE_SYMBOL_RE.test(normalizeSymbol(symbol));
}

export type FetchQuotesOptions = { signal?: AbortSignal; fetchImpl?: typeof fetch; max?: number };

/**
 * Fetch real quotes in groups of 25. One failed or unreadable group only marks its own symbols as
 * missing; the other groups' prices are still used. Throws only when no group returned a price.
 */
export async function fetchLiveQuotes(symbols: string[], opts: FetchQuotesOptions | AbortSignal = {}): Promise<LiveSnapshot> {
  const o: FetchQuotesOptions = opts instanceof AbortSignal ? { signal: opts } : opts;
  if (!apiConfigured()) throw new Error("No live price service configured.");
  const f = o.fetchImpl ?? fetch;
  const unique = [...new Set(symbols.map(normalizeSymbol).filter(Boolean))];
  const quotable = unique.filter(isQuotableSymbol);
  const list = quotable.slice(0, o.max ?? MAX_LIVE_SYMBOLS);
  const listed = new Set(list);
  // Never "0 missing" when something was left out: unquotable or over-the-cap symbols are missing too.
  const notAsked = unique.filter((s) => !listed.has(s));
  const chunks: string[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) chunks.push(list.slice(i, i + CHUNK));
  const settled = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const res = await f(apiUrl(`/quote?symbols=${encodeURIComponent(chunk.join(","))}`), {
        cache: "no-store",
        signal: o.signal ?? AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Live price service responded ${res.status}.`);
      const parsed = parseQuoteResponse(await res.json(), chunk);
      if (!parsed) throw new Error("Live price service sent an unreadable response.");
      return parsed;
    }),
  );
  const parts = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failedSymbols = settled.flatMap((r, i) => (r.status === "rejected" ? chunks[i]! : []));
  const quotes = parts.flatMap((p) => p.quotes);
  if (quotes.length === 0) {
    const firstError = settled.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
    throw firstError instanceof Error ? firstError : new Error("Live price service returned no prices.");
  }
  // A group that failed outright is a fault too: the answer is at best "partial".
  const primary = parts.reduce<PrimaryStatus | undefined>((acc, p) => worsePrimary(acc, p.primary), failedSymbols.length ? "partial" : undefined);
  return {
    quotes,
    missing: [...parts.flatMap((p) => p.missing), ...failedSymbols, ...notAsked],
    marketState: parts[0]?.marketState ?? "closed",
    asOf: parts[0]?.asOf ?? new Date().toISOString(),
    ...(primary ? { primary } : {}),
  };
}

// ---- freshness rules (one place) ---------------------------------------------------------------

/** A live quote older than this is treated as delayed (the same 20 minutes the price service uses). */
export const ORDER_QUOTE_MAX_AGE_MS = 20 * 60_000;

function quoteAgeMs(q: Pick<Quote, "asOf">, now: number): number {
  const t = q.asOf ? Date.parse(q.asOf) : NaN;
  return Number.isFinite(t) ? now - t : Number.POSITIVE_INFINITY;
}

/**
 * May a pending order execute on this quote? Only a real, current price during the regular session:
 * never a simulated (demo) price, a delayed one, a price saved on this device, or one older than
 * 20 minutes. Market orders the user places by hand follow their own rule (trade-fx.ts).
 */
export function canFillOrder(q: Quote | undefined, now: number, session?: WorkerMarketState): boolean {
  if (!q || q.source !== "live") return false;
  if (session !== undefined && session !== "open") return false;
  const age = quoteAgeMs(q, now);
  return age <= ORDER_QUOTE_MAX_AGE_MS && age >= -60_000;
}

/** May a price alert fire on this quote? Any real price (live or delayed), never a simulated one. */
export function canTriggerAlert(q: Quote | undefined): boolean {
  return Boolean(q) && q!.source !== "demo";
}

/**
 * Re-check an answer another Sentia tab shared (BroadcastChannel) exactly like an API answer.
 * Returns null for anything malformed.
 */
export function snapshotFromShared(data: unknown): { snapshot: LiveSnapshot; symbols: string[] } | null {
  if (!data || typeof data !== "object") return null;
  const d = data as { snapshot?: Partial<LiveSnapshot>; symbols?: unknown };
  const snap = d.snapshot;
  if (!snap || !Array.isArray(snap.quotes) || !Array.isArray(d.symbols)) return null;
  const symbols = d.symbols.filter((x): x is string => typeof x === "string").map(normalizeSymbol).filter(isQuotableSymbol).slice(0, MAX_LIVE_SYMBOLS);
  const parsed = parseQuoteResponse(
    {
      quotes: snap.quotes.filter((q) => q && (q.source === "live" || q.source === "delayed")).map((q) => ({ ...q, timestamp: q?.asOf, source: q?.provider, delayed: q?.source === "delayed" })),
      marketState: snap.marketState,
      asOf: snap.asOf,
      primary: snap.primary,
    },
    symbols,
  );
  if (!parsed || parsed.quotes.length === 0 || typeof snap.asOf !== "string" || Number.isNaN(Date.parse(snap.asOf))) return null;
  return { snapshot: parsed, symbols };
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
  const via = q.provider ? (q.provider === "yahoo" ? " from the backup source (Yahoo Finance)" : ` via ${q.provider === "finnhub" ? "Finnhub" : q.provider}`) : "";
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

/** `at` = when this one price was fetched (older saves lack it; their quote time is used instead). */
type CachedQuote = Quote & { at?: number };
type CachedQuotes = { v: 1; savedAt: number; marketState: WorkerMarketState; asOf: string; quotes: CachedQuote[] };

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
    // Each price keeps the time it was fetched, so saving one symbol never makes another one look recent.
    const older = (prev?.quotes ?? []).filter((q) => !fresh.has(q.symbol) && now - cachedAt(q, prev!.savedAt) <= QUOTE_CACHE_MAX_AGE_MS);
    const quotes: CachedQuote[] = [...snapshot.quotes.filter((q) => q.source !== "demo").map((q) => ({ ...q, at: now })), ...older].slice(0, QUOTE_CACHE_MAX_SYMBOLS);
    const body: CachedQuotes = { v: 1, savedAt: now, marketState: snapshot.marketState, asOf: snapshot.asOf, quotes };
    storage.setItem(QUOTE_CACHE_KEY, JSON.stringify(body));
  } catch {
    // storage full or blocked: the app simply waits for the live refresh
  }
}

/** When a saved price was fetched: its own stamp, else (older saves) the earlier of its quote time and the save. */
function cachedAt(q: CachedQuote, savedAt: number): number {
  if (typeof q.at === "number" && Number.isFinite(q.at)) return q.at;
  const t = q.asOf ? Date.parse(q.asOf) : NaN;
  return Number.isFinite(t) ? Math.min(t, savedAt) : savedAt;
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
      quotes: body.quotes.filter((q) => now - cachedAt(q, body.savedAt) <= QUOTE_CACHE_MAX_AGE_MS).map((q) => ({ symbol: q.symbol, price: q.price, previousClose: q.previousClose, change: q.change, changePercent: q.changePercent, timestamp: q.asOf, source: q.provider, delayed: true })),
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


// ---- how healthy the price feed really is (F25) ---------------------------------------------

export type FeedHealthLevel = "loading" | "demo" | "error" | "healthy" | "backup" | "delayed" | "saved";
export type FeedHealth = { level: FeedHealthLevel; label: string; detail: string };

type FeedInput = {
  status: string;
  quotes: readonly Pick<Quote, "source" | "asOf" | "provider">[];
  feed?: "live" | "demo";
  session?: WorkerMarketState;
  cached?: boolean;
  primary?: PrimaryStatus;
};

function sessionWords(session: WorkerMarketState | undefined, status: string): string {
  const s = session ?? (status === "open" ? "open" : "closed");
  return s === "open" ? "market open" : s === "pre" ? "pre-market" : s === "post" ? "after hours" : "market closed";
}

function ageWords(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 90) return `${min} min old`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h old` : `${Math.round(h / 24)} days old`;
}

/**
 * One honest line for the price feed (Home and Markets): a backup source, delayed prices or prices
 * saved on this device are never shown as "Real price · market open" (F25). Healthy means every real
 * price came from the main source and, during the session, none is older than 20 minutes.
 */
export function feedHealth(m: FeedInput, now: number = Date.now()): FeedHealth {
  if (m.status === "loading") return { level: "loading", label: "Loading prices…", detail: "Fetching prices." };
  if (m.status === "error") return { level: "error", label: "Market unavailable", detail: "Prices couldn't be loaded. Showing the last data." };
  if (m.feed !== "live") {
    return { level: "demo", label: "Demo prices · auto-updating", detail: "Prices are simulated for practice. They are not real market data." };
  }
  const real = m.quotes.filter((q) => q.source === "live" || q.source === "delayed");
  const ages = real.map((q) => (q.asOf ? now - Date.parse(q.asOf) : Number.NaN)).filter((a) => Number.isFinite(a));
  const oldest = ages.length ? Math.max(...ages) : 0;
  const session = m.session ?? (m.status === "open" ? "open" : "closed");
  const open = session === "open";
  const words = sessionWords(m.session, m.status);
  const oldWords = open && oldest > 0 ? ` · up to ${ageWords(oldest)}` : "";
  if (m.cached) {
    const newest = ages.length ? Math.min(...ages) : 0;
    return {
      level: "saved",
      label: `Saved prices${newest > 0 ? ` · ${ageWords(newest)}` : ""} · ${words}`,
      detail: "These are the last real prices saved on this device, shown while the price service is checked. Pending orders and price alerts wait for a fresh price.",
    };
  }
  const backupCount = real.filter((q) => q.provider === "yahoo").length;
  if (m.primary === "down" || m.primary === "off" || (backupCount > 0 && backupCount === real.length)) {
    return {
      level: "backup",
      label: `Backup prices${oldWords} · ${words}`,
      detail: "The main price source isn't answering, so these real prices come from the backup source and may lag the market. Pending orders and price alerts wait for a current price.",
    };
  }
  const delayedCount = real.filter((q) => q.source === "delayed").length;
  if (m.primary === "partial" || backupCount > 0 || (open && (delayedCount > 0 || oldest > ORDER_QUOTE_MAX_AGE_MS))) {
    return {
      level: "delayed",
      label: `Some prices delayed${oldWords} · ${words}`,
      detail: "Some prices come from the backup source or are older than usual; each price shows its own time. Orders and alerts use only current prices.",
    };
  }
  return { level: "healthy", label: `Real price · play money · ${words}`, detail: "Real market prices from the main source, simulated trades with play money." };
}
