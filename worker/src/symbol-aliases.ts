// Company-name search helpers shared by the app and the Worker (Dec 29, 2026). Keep src/lib/symbol-aliases.ts
// and worker/src/symbol-aliases.ts identical (a test checks it).
//
// People type what they call a company ("Google", "Facebook", "Coca Cola", "BP oil"), not its ticker or its
// legal name. `normalizeQuery` makes matching case- and punctuation-insensitive ("Coca-Cola" = "coca cola",
// "AT&T" = "at and t"), and ALIASES maps common names to US-listed tickers.

/** Common names → US tickers (first = the usual pick). Keys are normalized (see normalizeQuery). */
export const ALIASES: Readonly<Record<string, readonly string[]>> = {
  google: ["GOOGL", "GOOG"],
  alphabet: ["GOOGL", "GOOG"],
  youtube: ["GOOGL", "GOOG"],
  facebook: ["META"],
  instagram: ["META"],
  meta: ["META"],
  "coca cola": ["KO"],
  coke: ["KO"],
  pepsi: ["PEP"],
  "bp oil": ["BP"],
  "british petroleum": ["BP"],
  shell: ["SHEL"],
  exxon: ["XOM"],
  "exxon mobil": ["XOM"],
  mobil: ["XOM"],
  chevron: ["CVX"],
  apple: ["AAPL"],
  amazon: ["AMZN"],
  microsoft: ["MSFT"],
  nvidia: ["NVDA"],
  tesla: ["TSLA"],
  netflix: ["NFLX"],
  disney: ["DIS"],
  walmart: ["WMT"],
  "wal mart": ["WMT"],
  costco: ["COST"],
  target: ["TGT"],
  starbucks: ["SBUX"],
  mcdonalds: ["MCD"],
  nike: ["NKE"],
  "home depot": ["HD"],
  "jp morgan": ["JPM"],
  jpmorgan: ["JPM"],
  chase: ["JPM"],
  "bank of america": ["BAC"],
  "wells fargo": ["WFC"],
  "goldman sachs": ["GS"],
  goldman: ["GS"],
  "berkshire hathaway": ["BRK.B"],
  berkshire: ["BRK.B"],
  "at and t": ["T"],
  att: ["T"],
  verizon: ["VZ"],
  "t mobile": ["TMUS"],
  comcast: ["CMCSA"],
  boeing: ["BA"],
  "general electric": ["GE"],
  "general motors": ["GM"],
  ford: ["F"],
  "johnson and johnson": ["JNJ"],
  pfizer: ["PFE"],
  moderna: ["MRNA"],
  "eli lilly": ["LLY"],
  lilly: ["LLY"],
  "procter and gamble": ["PG"],
  "p and g": ["PG"],
  visa: ["V"],
  mastercard: ["MA"],
  paypal: ["PYPL"],
  "american express": ["AXP"],
  amex: ["AXP"],
  intel: ["INTC"],
  amd: ["AMD"],
  "advanced micro devices": ["AMD"],
  broadcom: ["AVGO"],
  oracle: ["ORCL"],
  salesforce: ["CRM"],
  adobe: ["ADBE"],
  ibm: ["IBM"],
  qualcomm: ["QCOM"],
  tsmc: ["TSM"],
  "taiwan semiconductor": ["TSM"],
  uber: ["UBER"],
  airbnb: ["ABNB"],
  spotify: ["SPOT"],
  palantir: ["PLTR"],
  snapchat: ["SNAP"],
  snap: ["SNAP"],
  reddit: ["RDDT"],
  pinterest: ["PINS"],
  "block square": ["SQ"],
  square: ["SQ"],
  "cash app": ["SQ"],
  coinbase: ["COIN"],
  robinhood: ["HOOD"],
  gamestop: ["GME"],
  amc: ["AMC"],
  toyota: ["TM"],
  sony: ["SONY"],
  alibaba: ["BABA"],
  "novo nordisk": ["NVO"],
  asml: ["ASML"],
  "west pharmaceutical": ["WST"],
  "s and p 500": ["VOO", "SPY", "IVV"],
  "sp 500": ["VOO", "SPY", "IVV"],
  "s and p": ["VOO", "SPY", "IVV"],
  nasdaq: ["QQQ"],
  "nasdaq 100": ["QQQ"],
  "total market": ["VTI"],
  "total stock market": ["VTI"],
  vanguard: ["VTI", "VOO", "VXUS", "BND"],
  bonds: ["BND", "AGG"],
};

/** Words that never decide a match ("Apple Inc", "the Coca-Cola company stock"). */
const FILLER = new Set(["inc", "incorporated", "corp", "corporation", "co", "company", "companies", "plc", "ltd", "limited", "sa", "nv", "ag", "the", "stock", "stocks", "shares", "share", "ticker", "holdings", "group", "class", "cl"]);

/** Lower-case words with punctuation removed, "&" read as "and", filler words dropped. */
export function normalizeQuery(raw: string): string {
  const words = raw
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const kept = words.filter((w) => !FILLER.has(w));
  return (kept.length ? kept : words).join(" ");
}

/** What the query could be as a ticker: "brk b" / "BRK-B" → "BRK.B", "goog" → "GOOG". */
export function tickerForm(raw: string): string {
  const up = raw.trim().toUpperCase();
  const m = /^([A-Z]{1,5})\s*[.\-/ ]\s*([A-Z])$/.exec(up);
  if (m) return `${m[1]}.${m[2]}`;
  return up.replace(/[^A-Z0-9.]/g, "");
}

/** Tickers an alias names for this query (exact alias, or the query starting with an alias word). */
export function aliasSymbols(raw: string): string[] {
  const q = normalizeQuery(raw);
  if (!q) return [];
  const exact = ALIASES[q];
  if (exact) return [...exact];
  // "google stock price" → google; "coca cola classic" → coca cola (longest alias at the start wins).
  let best: string | null = null;
  for (const key of Object.keys(ALIASES)) {
    if ((q === key || q.startsWith(`${key} `)) && (!best || key.length > best.length)) best = key;
  }
  return best ? [...(ALIASES[best] ?? [])] : [];
}

/** A display name without legal suffixes: "West Pharmaceutical Services, Inc." → "West Pharmaceutical Services". */
export function shortCompanyName(name: string): string {
  const out = name
    .replace(/\s*\((?:the\s+)?(?:new|adr|ads)\)\s*$/i, "")
    .replace(/[,\s]+(?:inc|incorporated|corp|corporation|co|company|plc|p\.l\.c|ltd|limited|s\.a|n\.v|a\/s|ag|se|holdings?|group)\.?$/i, "")
    .replace(/[,\s]+(?:inc|corp|co|plc|ltd)\.?$/i, "")
    .trim();
  return out || name;
}
