// Ticker search across the app's symbol universe (pure; unit-tested). The local
// directory covers the Markets universe, Time Machine / Legends tickers and the
// sector map's popular names. When the Sentia API has a /search endpoint, its
// results are merged in (see searchRemoteSymbols); otherwise search stays local.
import { apiConfigured, apiUrl } from "./api-config";
import { DEMO_UNIVERSE, KNOWN_NAMES } from "./market";
import { isValidSymbol, normalizeSymbol } from "./validation";
import { aliasSymbols, normalizeQuery, tickerForm } from "./symbol-aliases";

/** `tag`: a short listing note shown next to the name ("ADR", "ETF"), when known. */
export type SymbolEntry = { symbol: string; name: string; tag?: string };

/** Popular tickers (names only; they don't change demo pricing or the Markets list). */
const POPULAR: Record<string, string> = {
  IVV: "iShares Core S&P 500 ETF",
  DIA: "SPDR Dow Jones Industrial Average ETF",
  IWM: "iShares Russell 2000 ETF",
  VEA: "Vanguard FTSE Developed Markets ETF",
  VWO: "Vanguard FTSE Emerging Markets ETF",
  AGG: "iShares Core US Aggregate Bond ETF",
  TLT: "iShares 20+ Year Treasury Bond ETF",
  XLK: "Technology Select Sector SPDR Fund",
  XLF: "Financial Select Sector SPDR Fund",
  XLE: "Energy Select Sector SPDR Fund",
  XLV: "Health Care Select Sector SPDR Fund",
  VGT: "Vanguard Information Technology ETF",
  VNQ: "Vanguard Real Estate ETF",
  SMH: "VanEck Semiconductor ETF",
  ARKK: "ARK Innovation ETF",
  INTC: "Intel Corporation",
  AVGO: "Broadcom Inc.",
  ORCL: "Oracle Corporation",
  CRM: "Salesforce, Inc.",
  ADBE: "Adobe Inc.",
  CSCO: "Cisco Systems, Inc.",
  IBM: "International Business Machines Corporation",
  QCOM: "Qualcomm Incorporated",
  TXN: "Texas Instruments Incorporated",
  MU: "Micron Technology, Inc.",
  PLTR: "Palantir Technologies Inc.",
  SHOP: "Shopify Inc.",
  SNOW: "Snowflake Inc.",
  NOW: "ServiceNow, Inc.",
  TSM: "Taiwan Semiconductor Manufacturing Company",
  DIS: "The Walt Disney Company",
  T: "AT&T Inc.",
  VZ: "Verizon Communications Inc.",
  CMCSA: "Comcast Corporation",
  NYT: "The New York Times Company",
  CHTR: "Charter Communications, Inc.",
  HD: "The Home Depot, Inc.",
  NKE: "NIKE, Inc.",
  MCD: "McDonald's Corporation",
  SBUX: "Starbucks Corporation",
  AMC: "AMC Entertainment Holdings, Inc.",
  F: "Ford Motor Company",
  GM: "General Motors Company",
  LOW: "Lowe's Companies, Inc.",
  PEP: "PepsiCo, Inc.",
  PG: "The Procter & Gamble Company",
  WMT: "Walmart Inc.",
  COST: "Costco Wholesale Corporation",
  KR: "The Kroger Co.",
  CL: "Colgate-Palmolive Company",
  WFC: "Wells Fargo & Company",
  C: "Citigroup Inc.",
  GS: "The Goldman Sachs Group, Inc.",
  MS: "Morgan Stanley",
  V: "Visa Inc.",
  MA: "Mastercard Incorporated",
  PYPL: "PayPal Holdings, Inc.",
  COF: "Capital One Financial Corporation",
  SCHW: "The Charles Schwab Corporation",
  JNJ: "Johnson & Johnson",
  UNH: "UnitedHealth Group Incorporated",
  PFE: "Pfizer Inc.",
  LLY: "Eli Lilly and Company",
  MRK: "Merck & Co., Inc.",
  ABBV: "AbbVie Inc.",
  TMO: "Thermo Fisher Scientific Inc.",
  COP: "ConocoPhillips",
  SLB: "Schlumberger Limited",
  BA: "The Boeing Company",
  CAT: "Caterpillar Inc.",
  GE: "GE Aerospace",
  DAL: "Delta Air Lines, Inc.",
  UPS: "United Parcel Service, Inc.",
  HON: "Honeywell International Inc.",
  LMT: "Lockheed Martin Corporation",
  UNP: "Union Pacific Corporation",
  LIN: "Linde plc",
  NUE: "Nucor Corporation",
  NEE: "NextEra Energy, Inc.",
  DUK: "Duke Energy Corporation",
  SO: "The Southern Company",
  O: "Realty Income Corporation",
  PLD: "Prologis, Inc.",
  AMT: "American Tower Corporation",
  UBER: "Uber Technologies, Inc.",
  ABNB: "Airbnb, Inc.",
  COIN: "Coinbase Global, Inc.",
  SPOT: "Spotify Technology S.A.",
  SQ: "Block, Inc.",
  // Dec 29, 2026: more names people search for, incl. US-listed ADRs (foreign companies traded in New York).
  BP: "BP p.l.c.",
  SHEL: "Shell plc",
  XOM: "Exxon Mobil Corporation",
  CVX: "Chevron Corporation",
  TGT: "Target Corporation",
  AXP: "American Express Company",
  TMUS: "T-Mobile US, Inc.",
  MRNA: "Moderna, Inc.",
  SNAP: "Snap Inc.",
  RDDT: "Reddit, Inc.",
  PINS: "Pinterest, Inc.",
  HOOD: "Robinhood Markets, Inc.",
  TM: "Toyota Motor Corporation",
  SONY: "Sony Group Corporation",
  BABA: "Alibaba Group Holding Limited",
  NVO: "Novo Nordisk A/S",
  ASML: "ASML Holding N.V.",
  WST: "West Pharmaceutical Services, Inc.",
  GOOG: "Alphabet Inc. (Class C)",
  "BRK.B": "Berkshire Hathaway Inc. (Class B)",
  KO: "The Coca-Cola Company",
  JPM: "JPMorgan Chase & Co.",
  BAC: "Bank of America Corporation",
};

/** US-listed ADRs in the directory (shown with an "ADR" tag). */
const ADRS = new Set(["BP", "SHEL", "TM", "SONY", "BABA", "NVO", "ASML", "TSM", "SPOT"]);

function buildDirectory(): SymbolEntry[] {
  const map = new Map<string, string>();
  for (const e of DEMO_UNIVERSE) map.set(e.symbol, e.name);
  for (const [s, n] of Object.entries(KNOWN_NAMES)) if (!map.has(s)) map.set(s, n);
  for (const [s, n] of Object.entries(POPULAR)) if (!map.has(s)) map.set(s, n);
  return [...map].map(([symbol, name]) => (ADRS.has(symbol) ? { symbol, name, tag: "ADR" } : { symbol, name }));
}

export const SYMBOL_DIRECTORY: SymbolEntry[] = buildDirectory();

const normCache = new Map<string, string>();
function normName(name: string): string {
  let v = normCache.get(name);
  if (v === undefined) {
    v = normalizeQuery(name);
    if (normCache.size > 5000) normCache.clear();
    normCache.set(name, v);
  }
  return v;
}

/**
 * How well an entry matches (0 = not at all). Order: exact ticker > common name (alias) > ticker prefix >
 * name prefix > a word of the name > name contains. Case- and punctuation-insensitive ("coca cola" finds
 * "The Coca-Cola Company", "brk b" finds BRK.B).
 */
export function scoreEntry(e: SymbolEntry, raw: string, aliases: readonly string[] = aliasSymbols(raw)): number {
  const sym = e.symbol.toUpperCase();
  const t = tickerForm(raw);
  const n = normalizeQuery(raw);
  if (t && sym === t) return 100;
  const ai = aliases.indexOf(sym);
  if (ai >= 0) return 95 - ai;
  const tickerish = /^[A-Z][A-Z0-9.]{0,6}$/.test(t);
  if (tickerish && t.length <= 5 && sym.startsWith(t)) return 80 - Math.min(20, sym.length - t.length);
  if (!n) return 0;
  const name = normName(e.name);
  if (name.startsWith(n)) return 60;
  const compact = n.replace(/ /g, "");
  if (compact.length >= 3 && name.replace(/ /g, "").startsWith(compact)) return 58;
  if (name.split(" ").some((w) => w.startsWith(n)) || name.includes(` ${n}`)) return 50;
  if (n.length >= 3 && (name.includes(n) || name.replace(/ /g, "").includes(compact))) return 30;
  return 0;
}

/**
 * Rank matches for a query (see scoreEntry). `extra` (held/watched symbols, remote results) is merged in,
 * deduplicated by ticker; an alias ticker missing from every list is still offered with its ticker as name.
 */
export function searchSymbols(query: string, limit = 8, extra: SymbolEntry[] = []): SymbolEntry[] {
  const q = query.trim();
  if (!q) return [];
  const aliases = aliasSymbols(q);
  const seen = new Map<string, SymbolEntry>();
  for (const e of [...SYMBOL_DIRECTORY, ...extra]) {
    const sym = normalizeSymbol(e.symbol);
    if (!isValidSymbol(sym)) continue;
    const prev = seen.get(sym);
    // Keep the first name, but a later entry may add a listing tag.
    if (prev) {
      if (!prev.tag && e.tag) seen.set(sym, { ...prev, tag: e.tag });
      continue;
    }
    seen.set(sym, { symbol: sym, name: e.name || sym, ...(e.tag ? { tag: e.tag } : {}) });
  }
  for (const a of aliases) if (!seen.has(a) && isValidSymbol(a)) seen.set(a, { symbol: a, name: a });
  return [...seen.values()]
    .map((e) => ({ e, s: scoreEntry(e, q, aliases) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.e.symbol.length - b.e.symbol.length || a.e.symbol.localeCompare(b.e.symbol))
    .slice(0, limit)
    .map((x) => x.e);
}

/** Parse the API's /search response; anything malformed is dropped. */
export function parseSearchResponse(body: unknown): SymbolEntry[] {
  if (!body || typeof body !== "object") return [];
  const results = (body as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const out: SymbolEntry[] = [];
  for (const r of results.slice(0, 20)) {
    if (!r || typeof r !== "object") continue;
    const sym = typeof (r as { symbol?: unknown }).symbol === "string" ? normalizeSymbol((r as { symbol: string }).symbol) : "";
    const name = typeof (r as { name?: unknown }).name === "string" ? (r as { name: string }).name.slice(0, 80) : sym;
    const tag = typeof (r as { tag?: unknown }).tag === "string" ? (r as { tag: string }).tag.slice(0, 12) : "";
    if (isValidSymbol(sym)) out.push({ symbol: sym, name: name || sym, ...(tag ? { tag } : {}) });
  }
  return out;
}

let remoteUnavailable = false;
let remoteSupport: Promise<boolean> | null = null;

/**
 * Does the API's /health say ticker search is on? Older Workers don't list
 * `search` at all, so anything but an explicit `search: true` means "stay local".
 */
export function healthAllowsSearch(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  return (body as { search?: unknown }).search === true;
}

/** Ask /health once per page load; avoids a 404 in the console on Workers without /search. */
function remoteSearchSupported(): Promise<boolean> {
  if (!remoteSupport) {
    remoteSupport = fetch(apiUrl("/health"), { cache: "no-store", signal: AbortSignal.timeout(5000) })
      .then((res) => (res.ok ? res.json() : null))
      .then(healthAllowsSearch)
      .catch(() => {
        remoteSupport = null; // network blip: try again on the next search
        return false;
      });
  }
  return remoteSupport;
}

/** Tests only: forget what this page load learned about /search. */
export function resetRemoteSearchState() {
  remoteUnavailable = false;
  remoteSupport = null;
}

/** Answers already fetched this session (typing back over a query doesn't ask again). */
const remoteCache = new Map<string, SymbolEntry[]>();

/** Ask the Sentia API's /search (when configured). Never throws: returns [] on any problem. */
export async function searchRemoteSymbols(query: string, signal?: AbortSignal): Promise<SymbolEntry[]> {
  const q = query.trim();
  const cached = remoteCache.get(q.toLowerCase());
  if (cached) return cached;
  if (!apiConfigured() || remoteUnavailable || q.length < 2 || q.length > 30) return [];
  // Only letters, digits, spaces and . & ' - reach the API ("1234$" would just get a 400).
  if (!/^[A-Za-z0-9 .&'-]+$/.test(q)) return [];
  if (signal?.aborted) return [];
  try {
    if (!(await remoteSearchSupported())) return [];
    if (signal?.aborted) return [];
    const res = await fetch(apiUrl(`/search?q=${encodeURIComponent(q)}`), { cache: "no-store", signal: signal ?? AbortSignal.timeout(5000) });
    if (res.status === 404 || res.status === 503) {
      remoteUnavailable = true; // search went away or lost its market-data key: stay local this session
      return [];
    }
    if (!res.ok) return [];
    const items = parseSearchResponse(await res.json());
    if (items.length) {
      if (remoteCache.size > 200) remoteCache.clear();
      remoteCache.set(q.toLowerCase(), items);
    }
    return items;
  } catch {
    return [];
  }
}
