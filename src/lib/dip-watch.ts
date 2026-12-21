// "Hold through a dip" tracking and badge awards: run on every price update on every page, so
// they stay small and apart from the challenge catalogue (challenges.ts re-exports them).
import { quoteMap, round2 } from "./portfolio";
import { commit, nowIso } from "./storage";
import type { AppState, DipWatch, Quote } from "./types";
import { LIMITS, normalizeSymbol } from "./validation";

export const DIP_THRESHOLD_PCT = -5;

export function awardBadges(state: AppState, ids: string[]): AppState {
  const have = new Set(state.badges.map((b) => b.id));
  const add = [...new Set(ids)].filter((id) => !have.has(id)).map((id) => ({ id, earnedAt: nowIso() }));
  if (!add.length) return state;
  return commit({ ...state, badges: [...state.badges, ...add].slice(-LIMITS.maxBadges) });
}

/**
 * "Hold through a dip" tracking, run on each price update. A holding seen 5%+ below
 * its average cost is watched; if it later trades at or above cost while still held
 * (same position, never fully sold), the "hold-dip" badge is earned. Watches for
 * positions that were sold are dropped.
 */
export function trackDips(state: AppState, quotes: Quote[], now: number = Date.now()): { state: AppState; earned: boolean } {
  const prices = quoteMap(quotes);
  const held = new Map(state.holdings.map((h) => [h.id, h]));
  let dips: DipWatch[] = state.dips.filter((d) => held.has(d.holdingId));
  let changed = dips.length !== state.dips.length;
  let earned = false;
  const hasBadge = state.badges.some((b) => b.id === "hold-dip");

  for (const h of state.holdings) {
    const q = prices.get(normalizeSymbol(h.symbol));
    if (!q || !(q.price > 0) || !(h.avgCost > 0)) continue;
    // Rounded like the stored dipPct, so an unchanged price is never "a deeper dip" again: the
    // unrounded value compared below its own rounding made every price tick rewrite the state,
    // which re-ran the tick in a loop (React error #185, a save storm) for any holding in a dip.
    const pct = Math.max(-100, round2(((q.price - h.avgCost) / h.avgCost) * 100));
    const watch = dips.find((d) => d.holdingId === h.id);
    if (watch) {
      if (q.price >= h.avgCost) {
        dips = dips.filter((d) => d !== watch);
        changed = true;
        if (!hasBadge) earned = true;
      } else if (pct < watch.dipPct) {
        dips = dips.map((d) => (d === watch ? { ...d, dipPct: pct } : d));
        changed = true;
      }
    } else if (pct <= DIP_THRESHOLD_PCT && dips.length < LIMITS.maxHoldings) {
      dips = [...dips, { holdingId: h.id, symbol: normalizeSymbol(h.symbol), dipAt: new Date(now).toISOString(), dipPct: pct }];
      changed = true;
    }
  }
  if (!changed) return { state, earned: false };
  let next: AppState = commit({ ...state, dips });
  if (earned) next = awardBadges(next, ["hold-dip"]);
  return { state: next, earned };
}
