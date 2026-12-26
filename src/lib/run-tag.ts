// "Run N · $10K" tag (Dec 25, 2026): which practice run this is and the size it started at,
// shown on the profile and on shareable trade cards. Pure; unit-tested.
import { runNumber } from "./past-runs";
import { startingSizeOf } from "./storage";
import type { AppState } from "./types";

/** Compact money: $950, $1K, $10K, $12.5K, $1M, $1.5M (one decimal at most, trailing .0 dropped). */
export function compactMoney(value: number): string {
  if (!Number.isFinite(value)) return "$0";
  const sign = value < 0 ? "-" : "";
  const v = Math.abs(value);
  const unit = (n: number, suffix: string) => {
    const r = Math.round(n * 10) / 10;
    return `${sign}$${Number.isInteger(r) ? String(r) : r.toFixed(1)}${suffix}`;
  };
  if (v >= 999_950) return unit(v / 1_000_000, "M");
  if (v >= 1_000) return unit(v / 1_000, "K");
  return `${sign}$${Math.round(v)}`;
}

/** "Run 2 · $10K", or "Run 2" when the starting size isn't known. */
export function runTag(state: Pick<AppState, "pastRuns" | "startingSize" | "transactions">): string {
  const n = runNumber(state);
  const size = startingSizeOf(state);
  return size !== null && size > 0 ? `Run ${n} · ${compactMoney(size)}` : `Run ${n}`;
}
