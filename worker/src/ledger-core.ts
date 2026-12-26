// The one set of trade-ledger rules (Dec 23, 2026), shared by the app (src/lib/portfolio.ts,
// src/lib/storage.ts) and the Worker (trade-log.ts). Pure functions over plain objects, no
// dependencies (only the shared ./limits), so both builds compile the same file and can never disagree about money:
//
//   - buys, sells, cash moves and stock splits applied to a cash balance and positions, with the
//     checks that make an impossible trade fail (selling shares that aren't held, spending cash
//     that isn't there, withdrawing more than the balance);
//   - cost basis kept as a running dollar total per position (`costBasis`), so realized P/L adds
//     up the same however a position is sold (three 1-share sells = one 3-share sell);
//   - the 1,000-entry activity list: entries that fall off it roll into `history` (lifetime
//     realized P/L, net deposits, count) and plans/reviews move to `history.journal`, so lifetime
//     profit and the paid journal never depend on how many deposits came after them.

import { LIMITS, SYNC_MAX_BYTES } from "./limits";

export type Obj = Record<string, unknown>;

export const round2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;
/** Share counts and per-share cost keep 6 decimals (see portfolio.ts). */
export const roundQty = (v: number): number => Math.round(v * 1e6) / 1e6;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const sym = (v: unknown) => String(v ?? "").trim().toUpperCase();

/** Largest account save (UTF-8 bytes of the request body, decompressed), checked by both the app and the Worker. */
export { SYNC_MAX_BYTES };

/** Activity entries kept in the account's list (older ones roll into `history`). */
export const MAX_ACTIVITY = LIMITS.maxTransactions;
/** Positions an account can hold (the app's LIMITS.maxHoldings). */
export const MAX_POSITIONS = LIMITS.maxHoldings;
/** Plans and reviews kept after their activity entry rolled off the list. */
export const MAX_JOURNAL = LIMITS.maxJournal;
const SHARE_EPS = 1e-9;

export type LedgerHistory = {
  /** Activity entries rolled off the list. */
  trimmed: number;
  /** Their realized P/L. */
  realized: number;
  /** Their deposits − withdrawals. */
  netFlow: number;
  /** Buys with a pre-trade plan and reviewed sells among them (newest last). */
  journal: Obj[];
};

export const emptyHistory = (): LedgerHistory => ({ trimmed: 0, realized: 0, netFlow: 0, journal: [] });

/** A position's total cost in dollars (older saves have only shares × avgCost). */
export function basisOf(h: Obj): number {
  if (finite(h.costBasis) && h.costBasis >= 0) return h.costBasis;
  const shares = finite(h.shares) ? h.shares : 0;
  const avg = finite(h.avgCost) ? h.avgCost : 0;
  return round2(shares * avg);
}

export type Rejection = "invalid" | "no-position" | "insufficient-shares" | "insufficient-cash" | "max-position" | "too-many-positions";
export type Applied<H extends Obj> = { ok: true; cash: number; holdings: H[]; realizedGain: number } | { ok: false; reason: Rejection };

/** `fee` (Dec 25, 2026, realistic mode): a commission in dollars, paid on top of a buy and out of a sale's proceeds. */
type TradeIn = { symbol: string; shares: number; price: number; fee?: number };

function validTrade(t: TradeIn, maxPrice: number): boolean {
  const feeOk = t.fee === undefined || (finite(t.fee) && t.fee >= 0 && t.fee <= LIMITS.commissionMax);
  return feeOk && finite(t.shares) && t.shares > 0 && finite(t.price) && t.price > 0 && t.price <= maxPrice && sym(t.symbol).length > 0;
}

const feeOf = (t: TradeIn): number => (t.fee && t.fee > 0 ? round2(t.fee) : 0);

/** Buy into a position (weighted-average cost). `make` builds a new position's extra fields (id, name, dates). */
export function applyBuy<H extends Obj>(
  cash: number,
  holdings: H[],
  t: TradeIn,
  at: string,
  make: (symbol: string) => Omit<H, "symbol" | "shares" | "avgCost" | "costBasis">,
  limits: { maxShares: number; maxPrice: number; maxHoldings?: number } = { maxShares: LIMITS.maxShares, maxPrice: LIMITS.maxPrice, maxHoldings: MAX_POSITIONS },
): Applied<H> {
  if (!validTrade(t, limits.maxPrice)) return { ok: false, reason: "invalid" };
  const symbol = sym(t.symbol);
  // A commission is part of what the position cost (it raises the cost basis, as at a broker).
  const fee = feeOf(t);
  const cost = round2(t.shares * t.price + fee);
  if (cost > cash + 1e-9) return { ok: false, reason: "insufficient-cash" };
  const next = [...holdings];
  const i = next.findIndex((h) => sym(h.symbol) === symbol);
  if (i >= 0) {
    const h = next[i] as H;
    const prevShares = finite(h.shares) ? h.shares : 0;
    const shares = roundQty(prevShares + t.shares);
    if (shares > limits.maxShares) return { ok: false, reason: "max-position" };
    const costBasis = round2(basisOf(h) + cost);
    next[i] = { ...h, shares, costBasis, avgCost: roundQty(costBasis / shares), updatedAt: at };
  } else {
    if (t.shares > limits.maxShares) return { ok: false, reason: "max-position" };
    if (next.length >= (limits.maxHoldings ?? MAX_POSITIONS)) return { ok: false, reason: "too-many-positions" };
    next.push({ ...make(symbol), symbol, shares: roundQty(t.shares), avgCost: roundQty(fee ? cost / t.shares : t.price), costBasis: cost } as unknown as H);
  }
  return { ok: true, cash: round2(cash - cost), holdings: next, realizedGain: 0 };
}

/** Sell from a position: realized P/L = proceeds − the share of cost basis sold (all of it on a full close). */
export function applySell<H extends Obj>(cash: number, holdings: H[], t: TradeIn, at: string, maxPrice: number = LIMITS.maxPrice): Applied<H> {
  if (!validTrade(t, maxPrice)) return { ok: false, reason: "invalid" };
  const symbol = sym(t.symbol);
  const next = [...holdings];
  const i = next.findIndex((h) => sym(h.symbol) === symbol);
  if (i < 0) return { ok: false, reason: "no-position" };
  const h = next[i] as H;
  const held = finite(h.shares) ? h.shares : 0;
  if (t.shares > held + SHARE_EPS) return { ok: false, reason: "insufficient-shares" };
  const proceeds = round2(t.shares * t.price - feeOf(t));
  // A commission larger than a tiny sale is paid from cash, which must cover it.
  if (cash + proceeds < -1e-9) return { ok: false, reason: "insufficient-cash" };
  const basis = basisOf(h);
  const remaining = roundQty(held - t.shares);
  const full = remaining <= SHARE_EPS;
  const basisSold = full ? basis : round2((basis * t.shares) / held);
  const realizedGain = round2(proceeds - basisSold);
  if (full) next.splice(i, 1);
  else {
    const costBasis = round2(basis - basisSold);
    next[i] = { ...h, shares: remaining, costBasis, avgCost: finite(h.avgCost) ? h.avgCost : roundQty(costBasis / remaining), updatedAt: at };
  }
  return { ok: true, cash: round2(cash + proceeds), holdings: next, realizedGain };
}

/**
 * A stock split (or reverse split) of `ratio` new shares per old share, for the `shares` held when
 * it took effect: more shares at a lower cost each, same total cost basis, no cash moves.
 */
export function applySplit<H extends Obj>(cash: number, holdings: H[], t: { symbol: string; shares: number; ratio: number }, at: string): Applied<H> {
  if (!finite(t.ratio) || t.ratio <= 0 || t.ratio === 1 || !finite(t.shares) || t.shares <= 0) return { ok: false, reason: "invalid" };
  const symbol = sym(t.symbol);
  const next = [...holdings];
  const i = next.findIndex((h) => sym(h.symbol) === symbol);
  if (i < 0) return { ok: false, reason: "no-position" };
  const h = next[i] as H;
  const held = finite(h.shares) ? h.shares : 0;
  const affected = Math.min(t.shares, held);
  const shares = roundQty(held + affected * (t.ratio - 1));
  if (shares <= SHARE_EPS) return { ok: false, reason: "invalid" };
  const costBasis = basisOf(h);
  next[i] = { ...h, shares, costBasis, avgCost: roundQty(costBasis / shares), updatedAt: at };
  return { ok: true, cash, holdings: next, realizedGain: 0 };
}

/**
 * Apply one ledger entry exactly as recorded (used to replay trades saved on another device).
 * An entry that isn't possible any more (the shares were already sold, the cash already spent)
 * is rejected instead of inventing shares or cash.
 */
export function applyLedgerTx<H extends Obj>(cash: number, holdings: H[], tx: Obj, make: (symbol: string) => Omit<H, "symbol" | "shares" | "avgCost" | "costBasis">): Applied<H> {
  const at = String(tx.createdAt ?? "");
  const amount = finite(tx.amount) ? tx.amount : 0;
  if (tx.type === "deposit") return amount > 0 ? { ok: true, cash: round2(cash + amount), holdings, realizedGain: 0 } : { ok: false, reason: "invalid" };
  if (tx.type === "withdraw") {
    if (!(amount > 0)) return { ok: false, reason: "invalid" };
    if (amount > cash + 1e-9) return { ok: false, reason: "insufficient-cash" };
    return { ok: true, cash: round2(cash - amount), holdings, realizedGain: 0 };
  }
  const shares = finite(tx.shares) ? tx.shares : 0;
  if (tx.type === "split") return applySplit(cash, holdings, { symbol: String(tx.symbol ?? ""), shares, ratio: finite(tx.ratio) ? tx.ratio : 0 }, at);
  if (tx.type !== "buy" && tx.type !== "sell") return { ok: true, cash, holdings, realizedGain: 0 }; // informational
  const price = finite(tx.price) && tx.price > 0 ? tx.price : shares > 0 ? amount / shares : 0;
  const t: TradeIn = { symbol: String(tx.symbol ?? ""), shares, price, ...(finite(tx.fee) && tx.fee > 0 ? { fee: tx.fee } : {}) };
  return tx.type === "buy" ? applyBuy(cash, holdings, t, at, make) : applySell(cash, holdings, t, at);
}

/** Plain-language reason for a rejected entry (shown in the activity list). */
export function rejectionText(reason: Rejection): string {
  switch (reason) {
    case "no-position":
    case "insufficient-shares":
      return "those shares were already sold";
    case "insufficient-cash":
      return "that cash was already used";
    case "max-position":
      return "the position would be too large";
    case "too-many-positions":
      return "the account already holds the most positions it can";
    default:
      return "the entry was incomplete";
  }
}

// ---- the activity list and its history --------------------------------------------------------

/** A plan or review worth keeping after its activity entry rolls off the list. */
export const isJournalEntry = (tx: Obj): boolean => (tx.type === "buy" && Boolean(tx.plan)) || (tx.type === "sell" && Boolean(tx.review));

export function readHistory(raw: unknown): LedgerHistory {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyHistory();
  const h = raw as Obj;
  return {
    trimmed: finite(h.trimmed) && h.trimmed >= 0 ? Math.floor(h.trimmed) : 0,
    realized: finite(h.realized) ? h.realized : 0,
    netFlow: finite(h.netFlow) ? h.netFlow : 0,
    journal: Array.isArray(h.journal) ? (h.journal.filter((e) => e && typeof e === "object" && !Array.isArray(e)) as Obj[]) : [],
  };
}

/**
 * Keep the newest `max` activity entries; fold the rest into the history (P/L, net cash moves,
 * count) and move their plans/reviews to the journal. Returns the same arrays when nothing rolls off.
 */
export function rollActivity<T extends Obj>(transactions: T[], history: LedgerHistory, max: number = MAX_ACTIVITY, maxJournal: number = MAX_JOURNAL): { transactions: T[]; history: LedgerHistory } {
  if (transactions.length <= max) return { transactions, history };
  const cut = transactions.length - max;
  const gone = transactions.slice(0, cut);
  let { realized, netFlow } = history;
  const journal = [...history.journal];
  for (const tx of gone) {
    if (tx.type === "sell" && finite(tx.realizedGain)) realized += tx.realizedGain;
    if (tx.type === "deposit" && finite(tx.amount)) netFlow += tx.amount;
    if (tx.type === "withdraw" && finite(tx.amount)) netFlow -= tx.amount;
    if (isJournalEntry(tx)) journal.push(tx);
  }
  return {
    transactions: transactions.slice(cut),
    history: { trimmed: history.trimmed + gone.length, realized: round2(realized), netFlow: round2(netFlow), journal: journal.slice(Math.max(0, journal.length - maxJournal)) },
  };
}

/** Lifetime realized P/L: what rolled off the list plus what's still on it. */
export function lifetimeRealized(transactions: Obj[], history: unknown): number {
  let sum = readHistory(history).realized;
  for (const tx of transactions) if (tx.type === "sell" && finite(tx.realizedGain)) sum += tx.realizedGain;
  return round2(sum);
}
