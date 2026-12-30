// Company fundamentals, analyst trends, peers and sector-fund returns for the Market Explorer and the
// Compare Coach (Dec 29, 2026). Real data only: a field the source doesn't give is null ("—" in the app),
// never estimated.
//
//   GET /fundamentals?symbols=MSFT,GOOGL[&rec=1]  → { rows, errors, partial, source }   (≤ 4 symbols)
//   GET /peers?symbol=MSFT                        → { symbol, peers (≤ 3), more, source, asOf }  (checked: unknown/unpriced/foreign dropped, filled from same-industry curated stocks)
//   GET /universe                                 → { rows, pending, partial, source }   (Sentia's curated list)
//   GET /sectors                                  → { funds, benchmark, asOf, sources }  (11 SPDR sector ETFs + SPY)
//
// Sources: Finnhub (company profile, basic financials, recommendation trends, peers) with the Worker's
// FINNHUB_API_KEY; the 1-month sector-fund return is computed from Yahoo Finance daily closes (Finnhub's
// free plan has no daily candles). Every row carries the date it was fetched (asOf, New York date) and its
// source. Note: Finnhub's free key is for non-commercial use; a commercial data license is needed before
// relying on this for paying customers.
//
// Caching (Workers Free friendly): an in-memory layer per instance, then KV — company rows and peers for
// 24 h (kept up to 7 days as a labelled fallback when Finnhub can't be reached), the curated-list blob
// refreshed a few symbols per request, sector returns for 15 min. Finnhub calls share the 50/min budget
// with /quote (finnhubAllowed) and every path backs off for a minute after a 429.
import type { Env } from "./env";
import { QUOTABLE_SYMBOL_RE } from "./limits";
import { finnhubAllowed, finnhubCoolingDown, noteFinnhubRateLimited } from "./quote";
import universe from "./universe.json";

export const FUND_SOURCE = "Finnhub";
export const FRESH_MS = 24 * 3_600_000;
/** How long a row may still be shown (with its own asOf) when a refresh fails. */
export const STALE_KEEP_MS = 7 * 86_400_000;
export const SECTOR_FRESH_MS = 15 * 60_000;
export const MAX_COMPARE = 4;
/** Finnhub calls one request may make (Workers Free allows 50 outgoing calls per request). */
export const CALL_BUDGET = 24;
/** Curated-list symbols refreshed per /universe request. */
export const UNIVERSE_FILL_PER_REQUEST = 10;

export const UNIVERSE_STOCKS: readonly string[] = universe.stocks;
export const UNIVERSE_ETFS: readonly string[] = universe.etfs;

export const SECTOR_FUNDS = [
  { etf: "XLK", sector: "Information Technology" },
  { etf: "XLF", sector: "Financials" },
  { etf: "XLV", sector: "Health Care" },
  { etf: "XLY", sector: "Consumer Discretionary" },
  { etf: "XLC", sector: "Communication Services" },
  { etf: "XLI", sector: "Industrials" },
  { etf: "XLP", sector: "Consumer Staples" },
  { etf: "XLE", sector: "Energy" },
  { etf: "XLU", sector: "Utilities" },
  { etf: "XLRE", sector: "Real Estate" },
  { etf: "XLB", sector: "Materials" },
] as const;
export const BENCHMARK_FUND = "SPY";

type Num = number | null;

/** One company (or fund) as the app shows it. Percent fields are percents (17.9 = 17.9%). */
export type FundRow = {
  symbol: string;
  name: string | null;
  /** Finnhub's industry label (e.g. "Technology", "Banking"). */
  industry: string | null;
  country: string | null;
  /** Market value in US dollars (Finnhub reports millions; converted here). */
  marketCap: Num;
  logo: string | null;
  /** Revenue growth, trailing 12 months vs the year before (%). */
  revenueGrowth: Num;
  /** Net profit margin, trailing 12 months (%). */
  netMargin: Num;
  /** Price / earnings, trailing 12 months (null when earnings are negative or missing). */
  pe: Num;
  /** Total debt / total equity, latest quarter (ratio, 0.23 = 23 cents of debt per $1 of equity). */
  debtToEquity: Num;
  /** Price return over 52 weeks, 13 weeks and year to date (%). */
  return52w: Num;
  return13w: Num;
  returnYtd: Num;
  /** Dividend yield, trailing 12 months (%); 0 = pays none; null = unknown. */
  dividendYield: Num;
  /** Latest fiscal quarter the reported figures run through (YYYY-MM-DD), when Finnhub gives it. */
  fiscalPeriod: string | null;
  /** Analyst recommendation trend, newest month (only when asked for). */
  rec?: RecTrend | null;
  /** New York date the data was fetched from the source, and the exact time. */
  asOf: string;
  fetchedAt: string;
  source: typeof FUND_SOURCE;
};

export type RecTrend = { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number; total: number };

// ---- parsing (pure; tested) -------------------------------------------------------------------

const num = (v: unknown, digits = 2): Num => {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round((v + Number.EPSILON) * f) / f;
};
const str = (v: unknown, max = 120): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** The New York calendar date of a time. */
export function nyDate(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Finnhub /stock/profile2 + /stock/metric?metric=all → a row (null fields where the source has nothing). */
export function parseFundamentals(symbol: string, profile: unknown, metricBody: unknown, now: number): FundRow {
  const p = (profile && typeof profile === "object" ? profile : {}) as Record<string, unknown>;
  const body = (metricBody && typeof metricBody === "object" ? metricBody : {}) as { metric?: unknown; series?: unknown };
  const m = (body.metric && typeof body.metric === "object" ? body.metric : {}) as Record<string, unknown>;
  const capRaw = [p.marketCapitalization, m.marketCapitalization].find((v): v is number => typeof v === "number" && Number.isFinite(v));
  const capM = capRaw ?? null;
  const pe = num(m.peTTM) ?? num(m.peExclExtraTTM);
  const quarterly = ((body.series as { quarterly?: Record<string, { period?: unknown }[]> } | undefined)?.quarterly ?? {}) as Record<string, { period?: unknown }[]>;
  const latest = (quarterly.netMargin ?? quarterly.totalDebtToEquity ?? quarterly.salesPerShare ?? [])[0];
  const period = typeof latest?.period === "string" && /^\d{4}-\d{2}-\d{2}$/.test(latest.period) ? latest.period : null;
  const logo = str(p.logo, 300);
  return {
    symbol,
    name: str(p.name),
    industry: str(p.finnhubIndustry, 60),
    country: str(p.country, 8),
    marketCap: capM !== null && capM > 0 ? Math.round(capM * 1_000_000) : null,
    logo: logo && logo.startsWith("https://") ? logo : null,
    revenueGrowth: num(m.revenueGrowthTTMYoy),
    netMargin: num(m.netProfitMarginTTM),
    // A negative P/E (a loss) isn't a meaningful P/E: shown as "—" (n/m) rather than a number.
    pe: pe !== null && pe > 0 ? pe : null,
    debtToEquity: num(m["totalDebt/totalEquityQuarterly"]) ?? num(m["totalDebt/totalEquityAnnual"]),
    return52w: num(m["52WeekPriceReturnDaily"]),
    return13w: num(m["13WeekPriceReturnDaily"]),
    returnYtd: num(m.yearToDatePriceReturnDaily),
    // Finnhub reports an indicated annual dividend of exactly 0 for companies that pay none.
    dividendYield: num(m.currentDividendYieldTTM) ?? num(m.dividendYieldIndicatedAnnual) ?? (m.dividendIndicatedAnnual === 0 ? 0 : null),
    fiscalPeriod: period,
    asOf: nyDate(now),
    fetchedAt: new Date(now).toISOString(),
    source: FUND_SOURCE,
  };
}

/** Finnhub /stock/recommendation → the newest month (null when empty). */
export function parseRecommendation(body: unknown): RecTrend | null {
  if (!Array.isArray(body)) return null;
  const rows = body
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object" && typeof (r as { period?: unknown }).period === "string")
    .sort((a, b) => String(b.period).localeCompare(String(a.period)));
  const r = rows[0];
  if (!r) return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const out = { period: String(r.period).slice(0, 10), strongBuy: n(r.strongBuy), buy: n(r.buy), hold: n(r.hold), sell: n(r.sell), strongSell: n(r.strongSell), total: 0 };
  out.total = out.strongBuy + out.buy + out.hold + out.sell + out.strongSell;
  return out.total > 0 ? out : null;
}

/** A plain US ticker (MSFT, BRK.B, BF-B): a dot/dash suffix only for a share class (A–C), so foreign
 *  listings such as SHOP.TO or BMW.DE are left out of peers. */
export function usListedSymbol(s: string): boolean {
  return QUOTABLE_SYMBOL_RE.test(s) && /^[A-Z][A-Z0-9]{0,5}([.-][A-C])?$/.test(s);
}

/** Finnhub /stock/peers → up to `max` other US-listed tickers, in Finnhub's order. */
export function cleanPeers(symbol: string, body: unknown, max = 3): string[] {
  if (!Array.isArray(body)) return [];
  const out: string[] = [];
  for (const raw of body) {
    if (typeof raw !== "string") continue;
    const s = raw.trim().toUpperCase();
    if (s === symbol || !usListedSymbol(s) || out.includes(s)) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** Yahoo chart JSON (daily closes) → the 1-month return: last close vs the last close on/before the same day a month earlier. */
export function oneMonthReturn(body: unknown): { value: number; from: string; to: string } | null {
  const result = (body as { chart?: { result?: { timestamp?: unknown; indicators?: { quote?: { close?: unknown }[] } }[] } } | null)?.chart?.result?.[0];
  const ts = Array.isArray(result?.timestamp) ? (result.timestamp as unknown[]) : [];
  const closes = Array.isArray(result?.indicators?.quote?.[0]?.close) ? (result.indicators.quote[0].close as unknown[]) : [];
  const bars: { t: number; c: number }[] = [];
  for (let i = 0; i < ts.length; i += 1) {
    const t = Number(ts[i]);
    const c = Number(closes[i]);
    if (t > 0 && c > 0 && Number.isFinite(c)) bars.push({ t: t * 1000, c });
  }
  const last = bars[bars.length - 1];
  if (!last) return null;
  const target = new Date(last.t);
  target.setUTCMonth(target.getUTCMonth() - 1);
  let start: { t: number; c: number } | undefined;
  for (const b of bars) if (b.t <= target.getTime() + 12 * 3_600_000) start = b;
  if (!start || start === last) return null;
  return { value: num(((last.c - start.c) / start.c) * 100) ?? 0, from: nyDate(start.t), to: nyDate(last.t) };
}

// ---- fetching --------------------------------------------------------------------------------

type Fetcher = typeof fetch;

/**
 * Shared per-request state: how many Finnhub calls are left, whether we were rate limited, and how many
 * of the instance's per-minute Finnhub calls to leave free for live quotes (`reserve`).
 */
export type CallBudget = { left: number; limited: boolean; reserve: number };
/** Calls per minute left for live quotes by company-data requests, and by the curated-list background fill. */
export const QUOTE_RESERVE = 10;
export const FILL_RESERVE = 25;
export const newBudget = (left = CALL_BUDGET, reserve = QUOTE_RESERVE): CallBudget => ({ left, limited: false, reserve });

class RateLimited extends Error {}

async function finnhubGet(path: string, env: Env, f: Fetcher, now: number, budget: CallBudget): Promise<unknown> {
  const key = env.FINNHUB_API_KEY;
  if (!key) throw new Error("no key");
  if (budget.limited || budget.left <= 0 || finnhubCoolingDown(now) || !finnhubAllowed(now, budget.reserve)) {
    budget.limited = true;
    throw new RateLimited("budget");
  }
  budget.left -= 1;
  const res = await f(`https://finnhub.io/api/v1${path}`, { headers: { "X-Finnhub-Token": key }, signal: AbortSignal.timeout(5000) });
  if (res.status === 429) {
    noteFinnhubRateLimited(now);
    budget.limited = true;
    throw new RateLimited("429");
  }
  if (!res.ok) throw new Error(`finnhub ${res.status}`);
  return res.json();
}

// In-memory layer (per Worker instance).
const memRows = new Map<string, FundRow>();
const memPeers = new Map<string, { peers: string[]; at: number }>();
let memSectors: SectorAnswer | null = null;
let memUniverse: UniverseBlob | null = null;

export function clearFundamentalsCache() {
  memRows.clear();
  memPeers.clear();
  memSectors = null;
  memUniverse = null;
}

const rowKey = (s: string) => `fund:v1:${s}`;
const peersKey = (s: string) => `fund:peers:v2:${s}`;
const UNIVERSE_KEY = "fund:universe:v1";
const SECTORS_KEY = "fund:sectors:v1";
const KV_TTL = 8 * 86_400;

const fresh = (row: { fetchedAt: string } | null | undefined, now: number, ms = FRESH_MS) => !!row && now - Date.parse(row.fetchedAt) < ms;
const keepable = (row: { fetchedAt: string } | null | undefined, now: number) => !!row && now - Date.parse(row.fetchedAt) < STALE_KEEP_MS;

async function kvGet<T>(env: Env, key: string): Promise<T | null> {
  if (!env.SENTIA_KV) return null;
  try {
    return (await env.SENTIA_KV.get(key, "json")) as T | null;
  } catch {
    return null;
  }
}
async function kvPut(env: Env, key: string, value: unknown): Promise<void> {
  if (!env.SENTIA_KV) return;
  try {
    await env.SENTIA_KV.put(key, JSON.stringify(value), { expirationTtl: KV_TTL });
  } catch {
    // a failed cache write only costs a refetch later
  }
}

/** Fetch one company row from Finnhub (2 calls, 3 with the analyst trend). */
async function fetchRow(symbol: string, withRec: boolean, env: Env, f: Fetcher, now: number, budget: CallBudget): Promise<FundRow> {
  const metric = await finnhubGet(`/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`, env, f, now, budget);
  const profile = await finnhubGet(`/stock/profile2?symbol=${encodeURIComponent(symbol)}`, env, f, now, budget);
  const row = parseFundamentals(symbol, profile, metric, now);
  if (withRec) {
    try {
      row.rec = parseRecommendation(await finnhubGet(`/stock/recommendation?symbol=${encodeURIComponent(symbol)}`, env, f, now, budget));
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      row.rec = null;
    }
  }
  return row;
}

export type RowResult = { row: FundRow | null; error?: string; stale?: boolean };

/** One company's row: memory → KV → Finnhub; an old row (≤ 7 days, its own asOf) when the refresh fails. */
export async function getRow(symbol: string, withRec: boolean, env: Env, f: Fetcher, now: number, budget: CallBudget): Promise<RowResult> {
  const cached = memRows.get(symbol) ?? (await kvGet<FundRow>(env, rowKey(symbol)));
  const hasRec = (r: FundRow) => !withRec || r.rec !== undefined;
  if (cached && fresh(cached, now) && hasRec(cached)) {
    memRows.set(symbol, cached);
    return { row: cached };
  }
  try {
    const row = await fetchRow(symbol, withRec || cached?.rec !== undefined, env, f, now, budget);
    if (!row.name && row.marketCap === null && row.netMargin === null && row.return52w === null) {
      return { row: null, error: "No company data for this ticker." };
    }
    memRows.set(symbol, row);
    await kvPut(env, rowKey(symbol), row);
    return { row };
  } catch (e) {
    if (cached && keepable(cached, now)) return { row: cached, stale: true };
    return { row: null, error: e instanceof RateLimited ? "Data source is busy — try again in a minute." : "Company data is unavailable right now." };
  }
}

/** A peer worth showing: Finnhub knows the company and gives it a market value (a listed, priced stock). */
export function tradablePeer(row: Pick<FundRow, "name" | "marketCap"> | null | undefined): boolean {
  return !!row && !!row.name && row.marketCap !== null && row.marketCap > 0;
}

/** Same-industry stocks from Sentia's curated list, closest in market value first (fills thin peer lists). */
export function industryFill(base: Pick<FundRow, "symbol" | "industry" | "marketCap">, rows: readonly UniverseRow[], skip: readonly string[], max: number): string[] {
  if (!base.industry || max <= 0) return [];
  const cap = base.marketCap ?? 0;
  const dist = (r: UniverseRow) => (cap > 0 && r.marketCap ? Math.abs(Math.log(r.marketCap / cap)) : Number.POSITIVE_INFINITY);
  return rows
    .filter((r) => r.industry === base.industry && r.symbol !== base.symbol && !skip.includes(r.symbol) && UNIVERSE_STOCKS.includes(r.symbol) && tradablePeer(r))
    .sort((a, b) => dist(a) - dist(b) || a.symbol.localeCompare(b.symbol))
    .slice(0, max)
    .map((r) => r.symbol);
}

/** Peers to offer (≤ PEER_KEEP): Finnhub's list with unknown / unpriced / non-US tickers dropped, then filled
 *  from same-industry curated stocks so 2–3 real companies show. */
export const PEER_KEEP = 6;
const PEER_CHECK = 9;

export async function getPeers(symbol: string, env: Env, f: Fetcher, now: number, budget: CallBudget): Promise<{ peers: string[]; asOf: string } | null> {
  const mem = memPeers.get(symbol);
  if (mem && now - mem.at < FRESH_MS) return { peers: mem.peers, asOf: nyDate(mem.at) };
  const kv = await kvGet<{ peers: string[]; at: number }>(env, peersKey(symbol));
  if (kv && now - kv.at < FRESH_MS) {
    memPeers.set(symbol, kv);
    return { peers: kv.peers, asOf: nyDate(kv.at) };
  }
  let raw: string[];
  try {
    raw = cleanPeers(symbol, await finnhubGet(`/stock/peers?symbol=${encodeURIComponent(symbol)}`, env, f, now, budget), PEER_CHECK);
  } catch {
    return kv && now - kv.at < STALE_KEEP_MS ? { peers: kv.peers, asOf: nyDate(kv.at) } : null;
  }
  // Check each candidate (rows are cached, and the app asks for the same rows next).
  const peers: string[] = [];
  let complete = true;
  for (const s of raw) {
    if (peers.length >= PEER_KEEP) break;
    if (budget.limited || budget.left < 2) {
      complete = false;
      peers.push(s); // unchecked: the app still skips a peer without data
      continue;
    }
    const r = await getRow(s, false, env, f, now, budget);
    if (tradablePeer(r.row)) peers.push(s);
    else if (!r.row && r.error && r.error !== "No company data for this ticker.") complete = false;
  }
  if (peers.length < 3) {
    const base = budget.limited || budget.left < 2 ? null : (await getRow(symbol, false, env, f, now, budget)).row;
    const blob = memUniverse ?? (await kvGet<UniverseBlob>(env, UNIVERSE_KEY));
    if (base && blob?.rows) peers.push(...industryFill(base, Object.values(blob.rows), peers, 3 - peers.length));
  }
  const entry = { peers, at: now };
  if (complete) {
    memPeers.set(symbol, entry);
    await kvPut(env, peersKey(symbol), entry);
  }
  return { peers, asOf: nyDate(now) };
}

// ---- curated list ----------------------------------------------------------------------------

/** Compact row for the stock filters (no analyst trend). */
export type UniverseRow = Pick<FundRow, "symbol" | "name" | "industry" | "marketCap" | "dividendYield" | "return13w" | "return52w" | "returnYtd" | "asOf" | "fetchedAt">;
type UniverseBlob = { rows: Record<string, UniverseRow> };

const compact = (r: FundRow): UniverseRow => ({
  symbol: r.symbol,
  name: r.name,
  industry: r.industry,
  marketCap: r.marketCap,
  dividendYield: r.dividendYield,
  return13w: r.return13w,
  return52w: r.return52w,
  returnYtd: r.returnYtd,
  asOf: r.asOf,
  fetchedAt: r.fetchedAt,
});

/** Which curated symbols to refresh this time: missing first, then the oldest past 24 h. */
export function universeToFill(blob: UniverseBlob, now: number, max = UNIVERSE_FILL_PER_REQUEST): string[] {
  const all = [...UNIVERSE_STOCKS, ...UNIVERSE_ETFS];
  const missing = all.filter((s) => !blob.rows[s]);
  const old = all
    .filter((s) => blob.rows[s] && !fresh(blob.rows[s], now))
    .sort((a, b) => Date.parse(blob.rows[a]?.fetchedAt ?? "") - Date.parse(blob.rows[b]?.fetchedAt ?? ""));
  return [...missing, ...old].slice(0, max);
}

export async function getUniverse(env: Env, f: Fetcher, now: number, budget: CallBudget = newBudget(CALL_BUDGET, FILL_RESERVE)): Promise<{ rows: UniverseRow[]; pending: number; partial: boolean }> {
  let blob = memUniverse ?? (await kvGet<UniverseBlob>(env, UNIVERSE_KEY)) ?? { rows: {} };
  if (!blob.rows || typeof blob.rows !== "object") blob = { rows: {} };
  let changed = false;
  if (env.FINNHUB_API_KEY) {
    for (const symbol of universeToFill(blob, now)) {
      const etf = UNIVERSE_ETFS.includes(symbol);
      try {
        // Funds have no company profile on Finnhub: their row is the price returns only. Stocks are fetched
        // straight into the list (no per-symbol KV write, to stay far from the Workers Free KV write limit).
        const row = etf
          ? parseFundamentals(symbol, {}, await finnhubGet(`/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all`, env, f, now, budget), now)
          : await fetchRow(symbol, false, env, f, now, budget);
        blob.rows[symbol] = compact(row);
        changed = true;
      } catch {
        // rate limited or unavailable: keep what we have, try again on a later request
      }
      if (budget.limited || budget.left < 2) break;
    }
  }
  // Drop rows too old to show, and anything no longer on the list.
  const listed = new Set([...UNIVERSE_STOCKS, ...UNIVERSE_ETFS]);
  for (const [s, r] of Object.entries(blob.rows)) {
    if (!listed.has(s) || !keepable(r, now)) {
      delete blob.rows[s];
      changed = true;
    }
  }
  memUniverse = blob;
  if (changed) await kvPut(env, UNIVERSE_KEY, blob);
  const rows = Object.values(blob.rows);
  const pending = listed.size - rows.filter((r) => fresh(r, now)).length;
  return { rows, pending, partial: budget.limited };
}

// ---- sector funds ----------------------------------------------------------------------------

export type SectorFund = {
  etf: string;
  sector: string;
  /** 1-month price return from Yahoo daily closes, with the two closing dates used. */
  r1m: Num;
  r1mFrom: string | null;
  r1mTo: string | null;
  /** 13-week (≈ 3-month), year-to-date and 52-week price returns from Finnhub. */
  r3m: Num;
  rYtd: Num;
  r1y: Num;
  asOf: string;
};
export type SectorAnswer = { funds: SectorFund[]; benchmark: SectorFund | null; asOf: string; fetchedAt: string; sources: { r1m: string; r3m: string } };

async function yahooMonth(symbol: string, f: Fetcher): Promise<ReturnType<typeof oneMonthReturn>> {
  try {
    const res = await f(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=3mo`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SentiaPilot/1.0)", Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return oneMonthReturn(await res.json());
  } catch {
    return null;
  }
}

export async function getSectors(env: Env, f: Fetcher, now: number, budget: CallBudget = newBudget()): Promise<SectorAnswer> {
  if (memSectors && fresh(memSectors, now, SECTOR_FRESH_MS)) return memSectors;
  const kv = await kvGet<SectorAnswer>(env, SECTORS_KEY);
  if (kv && fresh(kv, now, SECTOR_FRESH_MS)) {
    memSectors = kv;
    return kv;
  }
  const list = [...SECTOR_FUNDS, { etf: BENCHMARK_FUND, sector: "S&P 500 (SPY)" }];
  const prior = new Map((kv ? [...kv.funds, ...(kv.benchmark ? [kv.benchmark] : [])] : []).map((x) => [x.etf, x]));
  // Three at a time: Yahoo answers bursts of parallel requests with 429s.
  const one = async ({ etf, sector }: { etf: string; sector: string }): Promise<SectorFund> => {
    const month = await yahooMonth(etf, f);
    let m: Record<string, unknown> = {};
    let got = false;
    try {
      const body = (await finnhubGet(`/stock/metric?symbol=${etf}&metric=all`, env, f, now, budget)) as { metric?: Record<string, unknown> };
      m = body.metric ?? {};
      got = true;
    } catch {
      // keep the previous numbers (with their own date) when Finnhub can't be reached
    }
    const old = prior.get(etf);
    const fin = got
      ? { r3m: num(m["13WeekPriceReturnDaily"]), rYtd: num(m.yearToDatePriceReturnDaily), r1y: num(m["52WeekPriceReturnDaily"]), asOf: nyDate(now) }
      : { r3m: old?.r3m ?? null, rYtd: old?.rYtd ?? null, r1y: old?.r1y ?? null, asOf: old?.asOf ?? nyDate(now) };
    return {
      etf,
      sector,
      r1m: month?.value ?? old?.r1m ?? null,
      r1mFrom: month?.from ?? old?.r1mFrom ?? null,
      r1mTo: month?.to ?? old?.r1mTo ?? null,
      ...fin,
    };
  };
  const funds: SectorFund[] = [];
  for (let i = 0; i < list.length; i += 3) funds.push(...(await Promise.all(list.slice(i, i + 3).map(one))));
  const answer: SectorAnswer = {
    funds: funds.filter((x) => x.etf !== BENCHMARK_FUND),
    benchmark: funds.find((x) => x.etf === BENCHMARK_FUND) ?? null,
    asOf: nyDate(now),
    fetchedAt: new Date(now).toISOString(),
    sources: { r1m: "Yahoo Finance daily closes", r3m: FUND_SOURCE },
  };
  // Only cache a complete answer for the full 15 minutes; a partial one is retried sooner.
  const complete = !budget.limited;
  if (!complete) answer.fetchedAt = new Date(now - SECTOR_FRESH_MS + 60_000).toISOString();
  memSectors = answer;
  await kvPut(env, SECTORS_KEY, answer);
  return answer;
}

// ---- request parsing -------------------------------------------------------------------------

export function parseCompareSymbols(raw: string | null): { symbols: string[] } | { error: string } {
  if (!raw) return { error: "Pass ?symbols=MSFT,GOOGL" };
  const out: string[] = [];
  for (const part of raw.slice(0, 120).split(",")) {
    const s = part.trim().toUpperCase();
    if (!s) continue;
    if (!QUOTABLE_SYMBOL_RE.test(s)) return { error: `Invalid symbol: ${s.slice(0, 12)}` };
    if (!out.includes(s)) out.push(s);
  }
  if (!out.length) return { error: "Pass ?symbols=MSFT,GOOGL" };
  if (out.length > MAX_COMPARE) return { error: `At most ${MAX_COMPARE} symbols.` };
  return { symbols: out };
}

export async function getRows(symbols: string[], withRec: boolean, env: Env, f: Fetcher, now: number, budget: CallBudget = newBudget()) {
  const rows: FundRow[] = [];
  const errors: { symbol: string; error: string }[] = [];
  const stale: string[] = [];
  for (const symbol of symbols) {
    const r = await getRow(symbol, withRec, env, f, now, budget);
    if (r.row) rows.push(r.row);
    else errors.push({ symbol, error: r.error ?? "unavailable" });
    if (r.stale) stale.push(symbol);
  }
  return { rows, errors, stale, partial: budget.limited, source: FUND_SOURCE };
}
