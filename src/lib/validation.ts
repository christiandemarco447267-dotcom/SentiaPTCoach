// Shared validation rules so the client forms, the saved-data schema and the Worker agree (F29).
// The numbers live in one file compiled into both builds: worker/src/limits.ts.
export { LIMITS, SYMBOL_REGEX, QUOTABLE_SYMBOL_RE, SEARCH_QUERY_RE, LEAGUE_CODE_RE, SYNC_MAX_BYTES } from "../../worker/src/limits";
import { QUOTABLE_SYMBOL_RE, SYMBOL_REGEX } from "../../worker/src/limits";

export function normalizeSymbol(raw: string): string {
  return raw.trim().toUpperCase();
}

export function isValidSymbol(raw: string): boolean {
  return SYMBOL_REGEX.test(raw.trim());
}

/**
 * A ticker a NEW trade, order, alert or watchlist entry may use: saved-data format AND one the price
 * service can quote (F29). Older saved tickers outside this rule still load (isValidSymbol).
 */
export function isTradableSymbol(raw: string): boolean {
  const s = normalizeSymbol(raw);
  return SYMBOL_REGEX.test(s) && QUOTABLE_SYMBOL_RE.test(s);
}

/** Parse a user-entered money/number string into a finite positive-or-zero number. */
export function parseAmount(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (cleaned === "") return null;
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return null;
  return value;
}
