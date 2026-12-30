// Company data for the Market Explorer, stock filters and Compare Coach (Dec 29, 2026).
//
// Everything here comes from the Sentia API (worker/src/fundamentals.ts → Finnhub company profile, basic
// financials, analyst recommendation trends and peers; sector-fund 1-month returns from Yahoo daily
// closes). Each value carries the date it was fetched and its source. A value the source doesn't give is
// null and shows as "—": nothing is estimated. Educational only, never a recommendation.
import { apiConfigured, apiUrl } from "./api-config";
import { MINUS } from "./format";
import { sectorOf, type Sector } from "./sectors";
import { UNIVERSE, type UniverseEntry, type UniverseKind } from "./universe";
import { aliasSymbols, normalizeQuery } from "./symbol-aliases";

export const DATA_SOURCE = "Finnhub";
export const DASH = "—";

export type RecTrend = { period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number; total: number };

export type FundRow = {
  symbol: string;
  name: string | null;
  industry: string | null;
  country: string | null;
  marketCap: number | null;
  logo: string | null;
  revenueGrowth: number | null;
  netMargin: number | null;
  pe: number | null;
  debtToEquity: number | null;
  return52w: number | null;
  return13w: number | null;
  returnYtd: number | null;
  dividendYield: number | null;
  fiscalPeriod: string | null;
  rec?: RecTrend | null;
  asOf: string;
  fetchedAt: string;
  source: string;
};

export type UniverseRow = Pick<FundRow, "symbol" | "name" | "industry" | "marketCap" | "dividendYield" | "return13w" | "return52w" | "returnYtd" | "asOf" | "fetchedAt">;

export type SectorFund = {
  etf: string;
  sector: string;
  r1m: number | null;
  r1mFrom: string | null;
  r1mTo: string | null;
  r3m: number | null;
  rYtd: number | null;
  r1y: number | null;
  asOf: string;
};
export type SectorAnswer = { funds: SectorFund[]; benchmark: SectorFund | null; asOf: string; fetchedAt: string; sources: { r1m: string; r3m: string } };

// ---- formatting (missing → "—") -----------------------------------------------------------------

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** "17.9%", "−4.9%" (signed when asked), "—" when missing. */
export function pctOrDash(v: number | null | undefined, signed = false, digits = 1): string {
  if (!isNum(v)) return DASH;
  const body = Math.abs(v).toFixed(digits);
  const zero = Number(body) === 0;
  return `${zero ? "" : v < 0 ? MINUS : signed ? "+" : ""}${body}%`;
}

/** "24.1" or "0.23" (ratios), "—" when missing. */
export function ratioOrDash(v: number | null | undefined, digits = 2): string {
  return isNum(v) ? v.toFixed(digits) : DASH;
}

/** "$3.44T", "$812B", "$4.2B", "$950M", "—". */
export function capOrDash(v: number | null | undefined): string {
  if (!isNum(v) || v <= 0) return DASH;
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(v >= 1e11 ? 0 : 1)}B`;
  return `$${(v / 1e6).toFixed(0)}M`;
}

/** "Dec 29, 2026" from a YYYY-MM-DD date (no time-zone shift). */
export function asOfLabel(date: string | null | undefined): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return DASH;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// ---- size, sector, dividend ------------------------------------------------------------------

export type SizeBucket = "mega" | "large" | "mid" | "small";
export const SIZE_LABELS: Record<SizeBucket, string> = {
  mega: "Mega cap ($200B+)",
  large: "Large cap ($10B–$200B)",
  mid: "Mid cap ($2B–$10B)",
  small: "Small cap (under $2B)",
};

/** Size by market value; null when the market value isn't known (never guessed). */
export function sizeBucket(marketCap: number | null | undefined): SizeBucket | null {
  if (!isNum(marketCap) || marketCap <= 0) return null;
  if (marketCap >= 200e9) return "mega";
  if (marketCap >= 10e9) return "large";
  if (marketCap >= 2e9) return "mid";
  return "small";
}

/** Finnhub's industry label → a sector, for tickers outside the curated list. */
const INDUSTRY_SECTOR: [RegExp, Sector][] = [
  [/semiconductor|technology|software|computer|electronic|communications equipment|it services/i, "Technology"],
  [/media|telecom|communication|entertainment|interactive/i, "Communication Services"],
  [/retail|auto|hotel|restaurant|leisure|textile|apparel|consumer products|distributors/i, "Consumer Discretionary"],
  [/food|beverage|tobacco|household|personal products/i, "Consumer Staples"],
  [/bank|insurance|financial|capital markets|diversified financ/i, "Financials"],
  [/pharma|biotech|health|life sciences|medical/i, "Health Care"],
  [/oil|gas|energy|coal/i, "Energy"],
  [/aerospace|defense|airline|machinery|industrial|construction|logistics|transport|road|rail|marine|building|commercial services|electrical equipment/i, "Industrials"],
  [/chemical|metals|mining|paper|packaging|materials|steel/i, "Materials"],
  [/utilit/i, "Utilities"],
  [/real estate|reit/i, "Real Estate"],
];

export function sectorFromIndustry(industry: string | null | undefined): Sector | null {
  if (!industry) return null;
  for (const [re, sector] of INDUSTRY_SECTOR) if (re.test(industry)) return sector;
  return null;
}

/** One row of the stock filters: Sentia's static labels, overridden by real data where present. */
export type ExplorerRow = {
  symbol: string;
  name: string;
  kind: UniverseKind;
  sector: Sector;
  industry: string | null;
  sells: string;
  marketCap: number | null;
  size: SizeBucket | null;
  dividendYield: number | null;
  /** null = unknown (no real data yet) */
  paysDividend: boolean | null;
  return13w: number | null;
  return52w: number | null;
  asOf: string | null;
  real: boolean;
};

export function explorerRows(rows: readonly UniverseRow[], universe: readonly UniverseEntry[] = UNIVERSE): ExplorerRow[] {
  const bySymbol = new Map(rows.map((r) => [r.symbol, r]));
  return universe.map((e) => {
    const r = bySymbol.get(e.symbol);
    const cap = e.kind === "stock" && r && isNum(r.marketCap) ? r.marketCap : null;
    const dy = r && isNum(r.dividendYield) ? r.dividendYield : null;
    return {
      symbol: e.symbol,
      name: r?.name ?? e.name,
      kind: e.kind,
      sector: e.sector !== "Other" ? e.sector : (sectorFromIndustry(r?.industry) ?? sectorOf(e.symbol)),
      industry: e.kind === "etf" ? "Fund (ETF)" : (r?.industry ?? null),
      sells: e.sells,
      marketCap: cap,
      size: e.kind === "stock" ? sizeBucket(cap) : null,
      dividendYield: dy,
      paysDividend: dy === null ? null : dy > 0,
      return13w: r && isNum(r.return13w) ? r.return13w : null,
      return52w: r && isNum(r.return52w) ? r.return52w : null,
      asOf: r?.asOf ?? null,
      real: !!r,
    };
  });
}

export type ExplorerFilter = {
  sector?: Sector | "";
  industry?: string;
  size?: SizeBucket | "";
  /** true = pays a dividend, false = doesn't, undefined = any */
  dividend?: boolean;
  /** "what they sell" keyword search (also matches name, ticker, industry) */
  q?: string;
  kind?: UniverseKind | "";
};

/** Apply the filters. A stock with unknown size / dividend is left out of those filters (never guessed in). */
export function filterExplorer(rows: readonly ExplorerRow[], f: ExplorerFilter): ExplorerRow[] {
  const words = (f.q ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9&.+-]/g, ""))
    .filter((w) => w.length >= 2);
  // Dec 29, 2026: common names too ("google" → GOOGL, "facebook" → META, "coca cola" → Coca-Cola).
  const alias = new Set(aliasSymbols(f.q ?? ""));
  const nq = normalizeQuery(f.q ?? "");
  return rows.filter((r) => {
    if (f.kind && r.kind !== f.kind) return false;
    if (f.sector && r.sector !== f.sector) return false;
    if (f.industry && r.industry !== f.industry) return false;
    if (f.size && r.size !== f.size) return false;
    if (f.dividend !== undefined && r.paysDividend !== f.dividend) return false;
    if (words.length) {
      const hay = `${r.symbol} ${r.name} ${r.sells} ${r.industry ?? ""} ${r.sector}`.toLowerCase();
      // Every word must match (plural-tolerant: "chips" finds "chip", "drinks" finds "drink").
      const wordsMatch = words.every((w) => hay.includes(w) || (w.endsWith("s") && hay.includes(w.slice(0, -1))));
      if (!wordsMatch && !alias.has(r.symbol) && !(nq.length >= 3 && normalizeQuery(r.name).includes(nq))) return false;
    }
    return true;
  });
}

/** Industries present in the rows (for the industry picker), sorted. */
export function industriesOf(rows: readonly ExplorerRow[], sector?: Sector | ""): string[] {
  return [...new Set(rows.filter((r) => r.kind === "stock" && r.industry && (!sector || r.sector === sector)).map((r) => r.industry as string))].sort();
}

/** Strongest trailing 13-week returns (past performance, not a prediction). */
export function momentumLeaders(rows: readonly ExplorerRow[], n = 5): ExplorerRow[] {
  return rows
    .filter((r) => r.kind === "stock" && isNum(r.return13w))
    .sort((a, b) => (b.return13w as number) - (a.return13w as number))
    .slice(0, n);
}

// ---- API (cached in memory for the session) ------------------------------------------------------

const TTL = 10 * 60_000;
const memo = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();

export function clearFundamentalsMemo() {
  memo.clear();
  inflight.clear();
}

async function getJson<T>(path: string, ttl = TTL, f: typeof fetch = fetch): Promise<T | null> {
  if (!apiConfigured()) return null;
  const hit = memo.get(path);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const running = inflight.get(path);
  if (running) return (await running) as T | null;
  const p = (async () => {
    try {
      const res = await f(apiUrl(path), { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return null;
      const body = (await res.json()) as T;
      memo.set(path, { at: Date.now(), value: body });
      return body;
    } catch {
      return null;
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, p);
  return (await p) as T | null;
}

export type UniverseAnswer = { rows: UniverseRow[]; pending: number; partial: boolean; source: string; asOf: string };
export type RowsAnswer = { rows: FundRow[]; errors: { symbol: string; error: string }[]; stale: string[]; partial: boolean; source: string };
export type PeersAnswer = { symbol: string; peers: string[]; more: string[]; asOf: string; source: string };

/** The curated list's real data. While the server is still filling it (`pending`), ask again a bit later. */
export function fetchUniverse(f?: typeof fetch) {
  return getJson<UniverseAnswer>("/universe", 60_000, f);
}
export function fetchSectors(f?: typeof fetch) {
  return getJson<SectorAnswer>("/sectors", TTL, f);
}
export function fetchFundamentals(symbols: string[], withRec = true, f?: typeof fetch) {
  return getJson<RowsAnswer>(`/fundamentals?symbols=${symbols.map(encodeURIComponent).join(",")}${withRec ? "&rec=1" : ""}`, TTL, f);
}
export function fetchPeers(symbol: string, f?: typeof fetch) {
  return getJson<PeersAnswer>(`/peers?symbol=${encodeURIComponent(symbol)}`, TTL, f);
}
