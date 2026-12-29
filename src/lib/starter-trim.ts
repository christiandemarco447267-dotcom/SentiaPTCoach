// Dec 29, 2026: existing accounts and the 20% starter VTI (Christian, 4:22 PM). New accounts start
// with VTI at 20% (account-size.ts); accounts made before that still hold the old 25% sample.
// Once per account, on the first real price for every holding:
//   1. "trimmed": the VTI position is still exactly the untouched starter lot (no VTI buys, sells,
//      splits or orders since the account / Reset started) and the account is in no league → sell
//      just enough whole shares at the current price that VTI is ≤ 20% of the total portfolio. $0
//      fee and slippage, proceeds to cash, one "Starter rebalance (20% guide)" sell that is not a
//      decision (no biases, report cards, check-ins, win rate, coach realized-P&L).
//   2. "offered": the account traded VTI or is in a league, and VTI is over 20% → nothing is sold;
//      Home/Insights show a one-time card ("Trim to 20%?") that opens a prefilled Sell.
//   3. "none": no starter VTI, or VTI is already ≤ 20%.
// The decision is kept in achievements.starterTrim20 (optional, no schema version bump). The sell's
// id is derived from the starter buy's id, so two devices doing it at once write the same record
// (the trade log keeps one). Pure; unit-tested in starter-trim-dec29.test.ts.
import { DISCIPLINE_RULES } from "./discipline";
import { commit, sell, STARTER_NOTES } from "./storage";
import type { AppState, Quote, Transaction } from "./types";
import { normalizeSymbol } from "./validation";

export const STARTER_TRIM_SYMBOL = "VTI";
export const STARTER_REBALANCE_NOTE = STARTER_NOTES.rebalance;
export const STARTER_TRIM_TOAST = "We trimmed your starter VTI to 20% to match the new sizing guide.";
export type StarterTrimOutcome = "trimmed" | "offered" | "none";

const guideShare = () => DISCIPLINE_RULES.maxPositionPct / 100;
const isVti = (tx: Pick<Transaction, "symbol">) => normalizeSymbol(tx.symbol ?? "") === STARTER_TRIM_SYMBOL;

/** The system "Starter rebalance (20% guide)" sell. */
export function isStarterRebalanceTx(tx: Pick<Transaction, "type" | "note">): boolean {
  return tx.type === "sell" && tx.note === STARTER_REBALANCE_NOTE;
}

/** The starter VTI buy of the current run, if any. */
function starterVtiBuy(state: AppState): Transaction | undefined {
  return state.transactions.find((tx) => tx.type === "buy" && tx.note === STARTER_NOTES.buy && isVti(tx));
}

/** FNV-1a 32-bit, hex. */
function fnv(text: string, seed = 0x811c9dc5): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The rebalance sell's id: the starter buy's uuid with its last 12 hex digits replaced (same version/variant bits). */
export function rebalanceTxId(buyId: string): string {
  const tail = (fnv(`${buyId}:trim20`) + fnv(`${buyId}:trim20`, 0x2c9277b5)).slice(0, 12);
  return `${buyId.slice(0, 24)}${tail}`;
}

/** Is VTI still exactly the untouched starter lot (nothing done to VTI since the run started)? */
export function vtiUntouched(state: AppState): boolean {
  const buy = starterVtiBuy(state);
  if (!buy || !buy.shares || buy.price === undefined) return false;
  const vtiTx = state.transactions.filter((tx) => (tx.type === "buy" || tx.type === "sell" || tx.type === "split") && isVti(tx));
  if (vtiTx.length !== 1 || vtiTx[0] !== buy || buy.edits?.length) return false;
  if (state.orders.some((o) => normalizeSymbol(o.symbol) === STARTER_TRIM_SYMBOL)) return false;
  const lots = state.holdings.filter((h) => normalizeSymbol(h.symbol) === STARTER_TRIM_SYMBOL);
  const lot = lots[0];
  return lots.length === 1 && !!lot && lot.shares === buy.shares && Math.abs(lot.avgCost - buy.price) < 0.005;
}

export type TrimPlan = { price: number; shares: number; keep: number; weightPct: number; total: number };

/**
 * VTI's share of the total portfolio (cash included) at real prices, and the whole shares to sell
 * so it is ≤ 20%. Null when VTI isn't held or a holding has no real price yet.
 */
export function vtiTrimPlan(state: AppState, quotes: readonly Quote[]): TrimPlan | null {
  const lot = state.holdings.find((h) => normalizeSymbol(h.symbol) === STARTER_TRIM_SYMBOL);
  if (!lot || lot.shares <= 0) return null;
  const real = new Map<string, number>();
  // Current real prices only: live quotes, never simulated or saved (delayed) ones.
  for (const q of quotes) if (q.source === "live" && Number.isFinite(q.price) && q.price > 0) real.set(normalizeSymbol(q.symbol), q.price);
  let total = state.cash;
  for (const h of state.holdings) {
    const p = real.get(normalizeSymbol(h.symbol));
    if (p === undefined) return null;
    total += h.shares * p;
  }
  const price = real.get(STARTER_TRIM_SYMBOL);
  if (price === undefined || total <= 0) return null;
  // Selling at $0 cost moves value from VTI to cash, so the total stays the same.
  let keep = Math.floor((guideShare() * total) / price + 1e-9);
  while (keep > 0 && keep * price > guideShare() * total + 1e-6) keep -= 1;
  keep = Math.min(keep, lot.shares);
  const shares = Math.max(0, Math.round((lot.shares - keep) * 1e6) / 1e6);
  return { price, shares, keep, weightPct: ((lot.shares * price) / total) * 100, total };
}

/** Is the "VTI is X% … Trim to 20%?" card due (offered, not dismissed, VTI still over 20%)? */
export function trimCardPlan(state: AppState, quotes: readonly Quote[]): TrimPlan | null {
  if (state.achievements.starterTrim20 !== "offered" || state.achievements.starterTrimCardDismissed) return null;
  const plan = vtiTrimPlan(state, quotes);
  return plan && plan.shares > 0 && plan.weightPct > DISCIPLINE_RULES.maxPositionPct ? plan : null;
}

/** Where the card's button goes: Trade, Sell VTI, the exact shares filled in. */
export function trimSellHref(shares: number): string {
  return `/app/trade/?symbol=${STARTER_TRIM_SYMBOL}&side=sell&shares=${shares}&focus=shares`;
}

/** The card's headline. */
export function trimCardTitle(plan: TrimPlan): string {
  return `VTI is ${Math.round(plan.weightPct)}% of your portfolio. Trim to ${DISCIPLINE_RULES.maxPositionPct}%?`;
}

function decided(state: AppState, outcome: StarterTrimOutcome): AppState {
  return { ...state, achievements: { ...state.achievements, starterTrim20: outcome } };
}

/**
 * The once-per-account decision. Returns the same state object when there is nothing to do yet
 * (already decided, or no real price for every holding).
 */
export function applyStarterTrim20(state: AppState, quotes: readonly Quote[]): { state: AppState; outcome: StarterTrimOutcome | null } {
  if (state.achievements.starterTrim20) return { state, outcome: null };
  const buy = starterVtiBuy(state);
  // Already rebalanced on another device (an older app there may have dropped the flag): just record it.
  if (buy && state.transactions.some((tx) => tx.id === rebalanceTxId(buy.id) || isStarterRebalanceTx(tx))) {
    return { state: commit(decided(state, "trimmed")), outcome: "trimmed" };
  }
  if (!buy || !state.holdings.some((h) => normalizeSymbol(h.symbol) === STARTER_TRIM_SYMBOL)) {
    return { state: commit(decided(state, "none")), outcome: "none" };
  }
  const plan = vtiTrimPlan(state, quotes);
  if (!plan) return { state, outcome: null };
  if (plan.shares <= 0) return { state: commit(decided(state, "none")), outcome: "none" };
  if (!vtiUntouched(state) || state.leagues.length > 0) return { state: commit(decided(state, "offered")), outcome: "offered" };

  const sold = sell(state, { symbol: STARTER_TRIM_SYMBOL, shares: plan.shares, price: plan.price }, STARTER_REBALANCE_NOTE);
  const id = rebalanceTxId(buy.id);
  // Not a decision: no thesis link (no "Thesis paid off", no share card), the deterministic id.
  const transactions = sold.transactions.map((tx, i, all) => {
    if (i !== all.length - 1 || !isStarterRebalanceTx(tx)) return tx;
    const { thesisId: _drop, ...rest } = tx;
    void _drop;
    return { ...rest, id };
  });
  return { state: commit(decided({ ...sold, transactions }, "trimmed")), outcome: "trimmed" };
}

/** Hide the Trim card for good. */
export function dismissTrimCard(state: AppState): AppState {
  if (state.achievements.starterTrimCardDismissed) return state;
  return commit({ ...state, achievements: { ...state.achievements, starterTrimCardDismissed: true } });
}
