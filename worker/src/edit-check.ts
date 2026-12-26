// Server-side check of edited trades (Dec 25, 2026). The app only lets a filled trade's fill price be
// edited to a realistic value: inside that market day's low–high (GET /dayrange), or, when no price
// data exists for that day, within ±20% (LIMITS.tradeEditBand) of the trade's ORIGINAL price. A
// modified app could skip that check, so every sync that carries a new or changed trade edit is
// checked here with the same rule and the same data before it is accepted:
//
//   - POST /account/log: a trade record whose edit fails is not added to the trade log
//     (the answer lists it under `invalidEdits`);
//   - POST /account/state: a copy holding a trade edit that fails is refused with 422 and
//     `invalidEdits`, and the app shows the reason (edit that trade again to fix it).
//
// What counts as a change: a trade whose `edits` list is longer than the logged copy's, or whose
// shares/price differ from the logged copy at the same number of edits (a price changed without an
// edit record), or whose recorded original price differs from the logged original. Trades the server
// has already accepted at these values are not checked again, so a sync never re-fetches prices for
// old edits. When the price source can't be reached the ±20% band applies (as in the app).

import { lookupDayRange, validRangeDate } from "./day-range";
import { LIMITS, QUOTABLE_SYMBOL_RE } from "./limits";
import type { LogDoc } from "./trade-log";

type Obj = Record<string, unknown>;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const PRICE_EPS = 0.005;
/** Most day-range lookups one sync may cause (more edited trades than this use the ±20% band). */
export const MAX_RANGE_LOOKUPS = 20;

export type EditProblem = {
  txId: string;
  symbol: string;
  /** The New York market date of the trade (YYYY-MM-DD). */
  date: string;
  price: number;
  low: number;
  high: number;
  /** "day-range" = that day's low–high; "band" = ±20% of the original; "original" = the recorded original price was changed. */
  source: "day-range" | "band" | "original";
};

/** The New York calendar date of an ISO time (the market day whose range applies; same as the app's tradeMarketDate). */
export function nyMarketDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const editsOf = (tx: Obj): Obj[] => (Array.isArray(tx.edits) ? (tx.edits.filter(isObj) as Obj[]) : []);
const originalOf = (tx: Obj): number => {
  const first = editsOf(tx)[0];
  return first && finite(first.price) ? first.price : finite(tx.price) ? tx.price : 0;
};

/**
 * Check the trades in `txs` against the trade log. `splits` = every split entry known for the account
 * (the copy's and the log's), used to scale a split-adjusted day range back to the trade day's prices.
 * Returns the trades whose edited price isn't allowed (empty = all fine).
 */
export async function checkTradeEdits(txs: unknown[], doc: LogDoc | null, splits: unknown[], f: typeof fetch, now: number): Promise<EditProblem[]> {
  const logged = new Map<string, Obj>();
  for (const r of doc?.records ?? []) if (r.k === "tx" && isObj(r.d) && typeof r.d.id === "string") logged.set(r.d.id, r.d);
  const splitList = splits.filter((s): s is Obj => isObj(s) && s.type === "split" && finite(s.ratio) && (s.ratio as number) > 0 && typeof s.createdAt === "string");
  const problems: EditProblem[] = [];
  let lookups = 0;
  for (const raw of txs) {
    if (!isObj(raw) || (raw.type !== "buy" && raw.type !== "sell")) continue;
    const tx = raw;
    const id = typeof tx.id === "string" ? tx.id : "";
    const symbol = String(tx.symbol ?? "").trim().toUpperCase();
    const price = finite(tx.price) ? tx.price : NaN;
    if (!id || !symbol || !Number.isFinite(price) || typeof tx.createdAt !== "string") continue;
    const edits = editsOf(tx);
    const prev = logged.get(id);
    const prevEdits = prev ? editsOf(prev).length : 0;
    const date = nyMarketDate(tx.createdAt);
    if (prev) {
      if (edits.length < prevEdits) continue; // an older copy: the server keeps its newer version
      const samePrice = finite(prev.price) && Math.abs(prev.price - price) < PRICE_EPS;
      const sameShares = finite(prev.shares) && finite(tx.shares) && Math.abs(prev.shares - tx.shares) < 1e-6;
      if (edits.length === prevEdits && samePrice && sameShares) continue; // already accepted
      // The original price can never change (it bounds every later edit).
      const orig = originalOf(prev);
      const claimed = edits[0] && finite(edits[0].price) ? edits[0].price : price;
      if (edits.length > 0 && Math.abs(claimed - orig) >= PRICE_EPS) {
        problems.push({ txId: id, symbol, date, price, low: orig, high: orig, source: "original" });
        continue;
      }
      if (edits.length === prevEdits) {
        // Shares or price changed without an edit record: allowed only if it still matches (it doesn't).
        problems.push({ txId: id, symbol, date, price, low: round2(finite(prev.price) ? prev.price : 0), high: round2(finite(prev.price) ? prev.price : 0), source: "original" });
        continue;
      }
    } else if (edits.length === 0) {
      continue; // a new trade, not an edit
    }
    const original = prev ? originalOf(prev) : originalOf(tx);
    let range: { low: number; high: number } | null = null;
    if (QUOTABLE_SYMBOL_RE.test(symbol) && validRangeDate(date, now) && lookups < MAX_RANGE_LOOKUPS) {
      lookups += 1;
      const r = await lookupDayRange(symbol, date, f, now);
      range = r === "unavailable" ? null : r;
    }
    let low: number;
    let high: number;
    let source: EditProblem["source"];
    if (range && range.low > 0 && range.high >= range.low) {
      let factor = 1;
      for (const s of splitList) if (String(s.symbol ?? "").toUpperCase() === symbol && String(s.createdAt) > tx.createdAt) factor *= s.ratio as number;
      low = round2(range.low * factor);
      high = round2(range.high * factor);
      source = "day-range";
    } else {
      low = round2(original * (1 - LIMITS.tradeEditBand));
      high = round2(original * (1 + LIMITS.tradeEditBand));
      source = "band";
    }
    if (price < low - PRICE_EPS || price > high + PRICE_EPS) problems.push({ txId: id, symbol, date, price, low, high, source });
  }
  return problems;
}

/** The plain-language reason shown in the app when a copy with an invalid edit is refused. */
export function editProblemText(p: EditProblem): string {
  const day = new Date(`${p.date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (p.source === "original") return `An edited ${p.symbol} trade from ${day} couldn't be saved: its original values were changed. Edit that trade again in Sentia; your other changes sync after that.`;
  const rule = p.source === "day-range" ? `within that day's range for ${p.symbol}` : `within 20% of the original price`;
  return `An edited ${p.symbol} trade from ${day} couldn't be saved: the fill price has to be ${rule}, ${money(p.low)} to ${money(p.high)}. Edit that trade again with a price in that range; your other changes sync after that.`;
}
