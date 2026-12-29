// Starting account size (Dec 25, 2026): the total a practice account starts with, picked at sign-up
// and changeable later from Settings (which archives the current run). Pure and framework-free;
// the seeding itself lives in storage.ts (createInitialState) and the archive in past-runs.ts.
import { DISCIPLINE_RULES } from "./discipline";
import { LIMITS } from "./validation";

/** The sizes offered as one-tap choices (whole dollars). */
export const ACCOUNT_SIZE_PRESETS = [1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 1_000_000] as const;

/** What a new account starts with when the user doesn't pick (closest preset to the old ~$41K–$47K demo). */
export const DEFAULT_ACCOUNT_SIZE = 50_000;

export const MIN_ACCOUNT_SIZE = LIMITS.minStartingSize;
export const MAX_ACCOUNT_SIZE = LIMITS.maxStartingSize;

/** A size the user may choose: whole dollars from $1,000 to $1,000,000. */
export function isValidAccountSize(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_ACCOUNT_SIZE && value <= MAX_ACCOUNT_SIZE;
}

export type SizeParse = { ok: true; value: number } | { ok: false; error: string };

/** Read a typed amount ("12500", "$12,500", "12,500.00"). Cents other than .00 are refused (whole dollars only). */
export function parseAccountSize(raw: string): SizeParse {
  const text = raw.trim().replace(/^\$/, "").replace(/,/g, "").replace(/\s+/g, "");
  if (!text) return { ok: false, error: "Enter an amount." };
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { ok: false, error: "Use numbers only, like 15000." };
  const value = Number(text);
  if (!Number.isFinite(value)) return { ok: false, error: "Use numbers only, like 15000." };
  if (!Number.isInteger(value)) return { ok: false, error: "Use whole dollars (no cents)." };
  if (value < MIN_ACCOUNT_SIZE) return { ok: false, error: "The smallest account is $1,000." };
  if (value > MAX_ACCOUNT_SIZE) return { ok: false, error: "The largest account is $1,000,000." };
  return { ok: true, value };
}

/** Short label for a preset button: $1K, $25K, $1M. */
export function accountSizeShort(value: number): string {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `$${value / 1_000_000}M`;
  if (value >= 1_000 && value % 1_000 === 0) return `$${value / 1_000}K`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/** Full label: $25,000. */
export function accountSizeLong(value: number): string {
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/**
 * Sample starter positions as a share of the account (the rest stays cash). `avgCost` is the price
 * used when the device has no saved real price yet (Dec 29, 2026 closes; was 2024 demo prices).
 * Since Dec 29, 2026 VTI is 20% (was 25%) so no starter position starts over the Discipline Score
 * sizing guide; the freed 5% stays cash (about 35% invested, 65% cash).
 */
export const STARTER_WEIGHTS = [
  { symbol: "VTI", weight: 0.2, avgCost: 362.76 },
  { symbol: "VXUS", weight: 0.08, avgCost: 77.97 },
  { symbol: "BND", weight: 0.07, avgCost: 70.66 },
] as const;

export type StarterSymbol = (typeof STARTER_WEIGHTS)[number]["symbol"];

/** The most any one starter position may be of the account at the price it is bought at (the sizing guide). */
export const STARTER_MAX_POSITION_SHARE = DISCIPLINE_RULES.maxPositionPct / 100;

/** Prices to buy the starter funds at (e.g. the device's last real quotes); missing or invalid ones use `avgCost`. */
export type StarterPrices = Partial<Record<string, number>>;

/** The starter funds' prices from a list of real quotes (e.g. the device's saved last prices). */
export function starterPricesFromQuotes(quotes: readonly { symbol: string; price: number }[]): StarterPrices {
  const out: StarterPrices = {};
  for (const w of STARTER_WEIGHTS) {
    const q = quotes.find((x) => x.symbol === w.symbol);
    if (q && Number.isFinite(q.price) && q.price > 0) out[w.symbol] = q.price;
  }
  return out;
}

function starterPrice(fallback: number, price: number | undefined): number {
  return typeof price === "number" && Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : fallback;
}

/**
 * Whole-share starter positions for an account of `size`, bought at `prices` when given (else the
 * fixed prices above). Shares are rounded down, so no position is over its weight or the sizing
 * guide at the buy price. Empty (cash only) when any of the three can't be bought as at least one
 * whole share, so a small account never gets a lopsided sample.
 */
export function starterPositions(size: number, prices: StarterPrices = {}): { symbol: StarterSymbol; shares: number; avgCost: number }[] {
  if (!Number.isFinite(size) || size <= 0) return [];
  const out = STARTER_WEIGHTS.map((w) => {
    const avgCost = starterPrice(w.avgCost, prices[w.symbol]);
    const budget = size * Math.min(w.weight, STARTER_MAX_POSITION_SHARE);
    let shares = Math.floor(budget / avgCost);
    // Float guard: never let rounding put a position a cent over its budget.
    while (shares > 0 && shares * avgCost > budget + 1e-9) shares -= 1;
    return { symbol: w.symbol, shares, avgCost };
  });
  return out.every((p) => p.shares >= 1) ? out : [];
}
