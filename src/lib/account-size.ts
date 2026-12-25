// Starting account size (Dec 25, 2026): the total a practice account starts with, picked at sign-up
// and changeable later from Settings (which archives the current run). Pure and framework-free;
// the seeding itself lives in storage.ts (createInitialState) and the archive in past-runs.ts.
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

/** Sample starter positions as a share of the account (the rest stays cash), at fixed demo prices. */
export const STARTER_WEIGHTS = [
  { symbol: "VTI", weight: 0.25, avgCost: 245.5 },
  { symbol: "VXUS", weight: 0.08, avgCost: 58.2 },
  { symbol: "BND", weight: 0.07, avgCost: 72.1 },
] as const;

export type StarterSymbol = (typeof STARTER_WEIGHTS)[number]["symbol"];

/**
 * Whole-share starter positions for an account of `size`. Empty (cash only) when any of the three
 * can't be bought as at least one whole share, so a small account never gets a lopsided sample.
 */
export function starterPositions(size: number): { symbol: StarterSymbol; shares: number; avgCost: number }[] {
  if (!Number.isFinite(size) || size <= 0) return [];
  const out = STARTER_WEIGHTS.map((w) => ({ symbol: w.symbol, shares: Math.floor((size * w.weight) / w.avgCost), avgCost: w.avgCost }));
  return out.every((p) => p.shares >= 1) ? out : [];
}
