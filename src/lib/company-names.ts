// Company names under tickers (Dec 29, 2026). One source for every list: the app's curated names (the same
// directory search uses), then company names the Sentia API returned before (Finnhub profile via /fundamentals),
// kept on this device. Unknown → null and the row shows the ticker only (never a guessed name).
import { SYMBOL_DIRECTORY } from "./symbols";
import { normalizeSymbol } from "./validation";
import { shortCompanyName } from "./symbol-aliases";

const KEY = "sentia.names.v1";
const MAX_SAVED = 400;
const curated = new Map<string, string>(SYMBOL_DIRECTORY.map((e) => [e.symbol, e.name]));
let saved: Map<string, string> | null = null;

function load(): Map<string, string> {
  if (saved) return saved;
  saved = new Map();
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
    const obj = raw ? (JSON.parse(raw) as unknown) : null;
    if (obj && typeof obj === "object") {
      for (const [s, n] of Object.entries(obj as Record<string, unknown>)) if (typeof n === "string" && n) saved.set(s, n.slice(0, 80));
    }
  } catch {
    /* private mode / bad JSON: names just come from the curated list */
  }
  return saved;
}

/** Full company name for a ticker, or null when Sentia doesn't know it. */
export function companyName(symbol: string): string | null {
  const s = normalizeSymbol(symbol);
  const n = curated.get(s) ?? load().get(s);
  return n && n !== s ? n : null;
}

/** Short display name ("West Pharmaceutical Services"), or null. */
export function shortName(symbol: string): string | null {
  const n = companyName(symbol);
  return n ? shortCompanyName(n) : null;
}

/** "West Pharmaceutical Services · 4 shares" (or just the detail when the name is unknown). */
export function nameLine(symbol: string, detail?: string): { text: string; label: string } {
  const full = companyName(symbol);
  const short = full ? shortCompanyName(full) : null;
  const parts = [short, detail].filter((p): p is string => !!p);
  const labelParts = [full, detail].filter((p): p is string => !!p);
  return { text: parts.join(" · "), label: labelParts.join(", ") };
}

/** Remember names the API returned (only for tickers the curated list lacks). Returns true if anything changed. */
export function rememberNames(rows: readonly { symbol: string; name?: string | null }[]): boolean {
  const m = load();
  let changed = false;
  for (const r of rows) {
    const s = normalizeSymbol(r.symbol);
    const n = (r.name ?? "").trim().slice(0, 80);
    if (!n || n === s || curated.has(s) || m.get(s) === n) continue;
    m.set(s, n);
    changed = true;
  }
  if (!changed) return false;
  while (m.size > MAX_SAVED) {
    const first = m.keys().next().value;
    if (first === undefined) break;
    m.delete(first);
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(m)));
  } catch {
    /* storage full: keep in memory */
  }
  return true;
}

/** Tickers in this list Sentia has no name for yet (at most 10 per ask). */
export function unknownNames(symbols: readonly string[]): string[] {
  return [...new Set(symbols.map(normalizeSymbol))].filter((s) => s && !companyName(s)).slice(0, 10);
}

/** Test hook. */
export function resetNameCache(): void {
  saved = null;
}
