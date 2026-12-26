// Realistic mode (Dec 25, 2026). ON by default for new accounts ($0 commission, 0.05% market-order
// slippage); accounts saved before that keep it off unless the user turns it on. While on, every NEW
// trade pays the commission (editable $0–$10) and market orders fill slightly worse than the quote
// (editable 0–1%), so practice results look more like a real account.
// Trades made before it was turned on are never changed, and turning it off only affects later trades.
//
// Friend leagues: the costs would make league standings unequal, so realistic mode is PAUSED while the
// account is in any league (no costs are applied) and the switch can't be changed until every league is
// left. League scoring therefore never includes realistic-mode costs.
import { formatCurrency } from "./format";
import { round2, TradeError } from "./portfolio";
import type { AppState, Settings } from "./types";
import { LIMITS } from "./validation";

export type TradeCosts = { fee: number; slippagePct: number };
export type CostKind = "market" | "order";

/** True when realistic mode is on but paused because the account is in a friend league. */
export function realisticPaused(state: Pick<AppState, "settings" | "leagues">): boolean {
  return Boolean(state.settings.realisticMode) && state.leagues.length > 0;
}

/**
 * The costs a new trade pays right now: null when realistic mode is off (or paused by a league).
 * Limit and stop orders pay the commission only; they fill at the market price when triggered.
 */
export function realisticCosts(state: Pick<AppState, "settings" | "leagues">, kind: CostKind): TradeCosts | null {
  const s = state.settings;
  if (!s.realisticMode || state.leagues.length > 0) return null;
  const fee = clampCommission(s.commission);
  const slippagePct = kind === "market" ? clampSlippage(s.slippagePct) : 0;
  return fee > 0 || slippagePct > 0 ? { fee, slippagePct } : null;
}

export function clampCommission(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : LIMITS.commissionDefault;
  return round2(Math.min(LIMITS.commissionMax, Math.max(0, n)));
}

export function clampSlippage(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : LIMITS.slippageDefaultPct;
  return Math.round(Math.min(LIMITS.slippageMaxPct, Math.max(0, n)) * 1000) / 1000;
}

/** The fill after slippage: a buy pays a little more, a sale gets a little less (whole cents). */
export function slippedPrice(price: number, side: "buy" | "sell", slippagePct: number): number {
  if (!(slippagePct > 0)) return price;
  const f = slippagePct / 100;
  return round2(side === "buy" ? price * (1 + f) : price * (1 - f));
}

/** The hint under the trade form: "0.05% slippage on market orders" when there is no commission. */
export function costsHint(c: TradeCosts | null, kind: CostKind): string {
  const line = costsLine(c);
  if (!c || !line) return "";
  if (kind !== "market") return `Realistic mode: ${line} when the order fills.`;
  return c.fee > 0 ? `Realistic mode: ${line} per trade. Change it in Settings.` : `Realistic mode: market orders fill ${c.slippagePct}% worse than the quote. Change it in Settings.`;
}

/** "+ $1.00 commission, 0.05% slippage" style line for confirmations and the activity list ("" when none). */
export function costsLine(c: { fee?: number; slippagePct?: number } | null | undefined): string {
  if (!c) return "";
  const parts: string[] = [];
  if (c.fee && c.fee > 0) parts.push(`${formatCurrency(c.fee)} commission`);
  if (c.slippagePct && c.slippagePct > 0) parts.push(`${c.slippagePct}% slippage`);
  return parts.join(", ");
}

/**
 * The settings change for the realistic-mode controls. Refused (with a plain reason) while the account
 * is in a friend league, so nobody can switch costs on or off mid-league.
 */
export function realisticSettingsPatch(state: Pick<AppState, "settings" | "leagues">, patch: Partial<Pick<Settings, "realisticMode" | "commission" | "slippagePct">>): Partial<Settings> {
  if (state.leagues.length > 0) throw new TradeError("Realistic mode can't be changed while you're in a friend league, so everyone in the league trades on the same terms. Leave your leagues to change it.");
  const out: Partial<Settings> = {};
  if (patch.realisticMode !== undefined) out.realisticMode = Boolean(patch.realisticMode);
  if (patch.commission !== undefined) out.commission = clampCommission(patch.commission);
  if (patch.slippagePct !== undefined) out.slippagePct = clampSlippage(patch.slippagePct);
  return out;
}

/** The tip's sentence for these settings on the Trade page (Dec 25, 2026; shown once while realistic mode is on). */
export function realisticTipText(slippagePct: number, commission: number): string {
  const slip = clampSlippage(slippagePct);
  const fee = clampCommission(commission);
  const fills = slip > 0 ? `market orders fill ${slip}% worse than the quote, like a real broker` : "trades cost what a real broker would charge";
  const feePart = fee > 0 ? `, plus ${formatCurrency(fee)} commission per trade` : "";
  return `Realistic mode is on: ${fills}${feePart}.`;
}
