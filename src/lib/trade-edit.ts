// Editing a FILLED trade (Dec 25, 2026). A filled buy or sell can be corrected (shares and fill price;
// never its date, which would reorder the history and the performance chart). The whole activity
// list is replayed from the opening deposit with the shared ledger rules (ledger-core.ts), so cash,
// positions, average cost and realized P/L after the trade all recompute; the performance points
// after it are re-valued and their time-weighted index re-chained. Goals, streaks, the Discipline
// Score and challenge progress are computed from the ledger, so they follow on their own.
//
// Guards:
//   - an edit that leaves too little cash or too few shares for any later entry is refused, naming it;
//   - the fill price must sit inside that day's low–high when price data for the day is known,
//     otherwise within ±20% of the trade's ORIGINAL price (repeated edits can't walk it further);
//   - friend leagues: while the account is in any league, filled trades can't be edited at all.
//     League standings are published from this account's own returns, and a past edit changes those
//     returns, so locking is the safer rule (scoring with original values would need the server to
//     keep a second, unedited copy of every account). Leave every league to edit again.
//   - only the current run's own trades (not the sample starter's), only while its whole history is
//     still in the activity list (nothing rolled off), and only when replaying it reproduces today's
//     cash and positions — otherwise the recompute couldn't be trusted, so the edit is refused.
// Every edit keeps the values it replaced on the trade (`edits`, oldest first = the original).

import { estimatePrice, priceObservations } from "./benchmark";
import { buildWeeklyReport, weekKey } from "./report-card";
import { formatCurrency, formatDate, formatNumber } from "./format";
import { applyLedgerTx, roundQty } from "./ledger";
import { nameForSymbol } from "./market";
import { round2, TradeError } from "./portfolio";
import { commit, isStarterTx, newId, nowIso } from "./storage";
import type { AppState, Holding, PerfSnapshot, Transaction } from "./types";
import { LIMITS, normalizeSymbol } from "./validation";

export type DayRange = { low: number; high: number };
export type TradeEditInput = { shares: number; price: number };

/** Why a trade can't be edited (null = it can). */
export function tradeEditBlock(state: AppState, tx: Pick<Transaction, "id" | "type" | "note">): string | null {
  if (tx.type !== "buy" && tx.type !== "sell") return "Only filled buys and sells can be edited.";
  if (isStarterTx(tx)) return "The sample starter positions can't be edited. Use Start fresh to replace them.";
  if (state.leagues.length > 0) return "Filled trades can't be edited while you're in a friend league, so league standings stay fair. Leave your leagues to edit trades.";
  if (!state.transactions.some((t) => t.id === tx.id)) return "This trade is no longer in your activity list.";
  if (state.history.trimmed > 0) return "Older activity has rolled into your lifetime totals, so trades can't be recomputed safely any more.";
  const t = state.transactions.find((x) => x.id === tx.id);
  if (t && (t.edits?.length ?? 0) >= LIMITS.maxTxEdits) return `A trade can be edited up to ${LIMITS.maxTxEdits} times.`;
  return null;
}

/** The trade's original fill price (before any edit). */
export function originalPrice(tx: Pick<Transaction, "price" | "edits">): number {
  return tx.edits?.[0]?.price ?? tx.price ?? 0;
}

/** Splits recorded after the trade multiply its quoted (split-adjusted) day range back to that day's prices. */
function splitFactorAfter(state: AppState, tx: Transaction): number {
  const sym = normalizeSymbol(tx.symbol ?? "");
  let factor = 1;
  for (const t of state.transactions) {
    if (t.type === "split" && normalizeSymbol(t.symbol ?? "") === sym && t.createdAt > tx.createdAt && t.ratio) factor *= t.ratio;
  }
  return factor;
}

export type PriceBounds = { low: number; high: number; source: "day-range" | "band" };

/** The fill prices this trade may be edited to: that day's low–high, else ±20% of the original. */
export function editPriceBounds(state: AppState, tx: Transaction, dayRange: DayRange | null): PriceBounds {
  if (dayRange && dayRange.low > 0 && dayRange.high >= dayRange.low) {
    const f = splitFactorAfter(state, tx);
    return { low: round2(dayRange.low * f), high: round2(dayRange.high * f), source: "day-range" };
  }
  const base = originalPrice(tx);
  return { low: round2(base * (1 - LIMITS.tradeEditBand)), high: round2(base * (1 + LIMITS.tradeEditBand)), source: "band" };
}

/** The market date (New York) a trade was made on, YYYY-MM-DD: the day whose low–high applies. */
export function tradeMarketDate(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

type Pos = Holding;
type Step = { cash: number; holdings: Pos[] };

function describe(tx: Transaction): string {
  const what = tx.type === "buy" ? "buy" : tx.type === "sell" ? "sale" : tx.type === "withdraw" ? "withdrawal" : tx.type;
  const size = tx.shares && tx.symbol ? ` of ${formatNumber(tx.shares)} ${tx.symbol}` : "";
  return `your ${what}${size} on ${formatDate(tx.createdAt)}`;
}

/**
 * Replay the activity list from an empty account. Returns each entry as recomputed (cashAfter,
 * amount, realizedGain; a split's share count follows what was held) and the cash/positions after
 * every entry, or the first entry that is no longer possible.
 */
function replay(state: AppState, txs: Transaction[]): { ok: true; txs: Transaction[]; steps: Step[] } | { ok: false; at: Transaction; reason: string } {
  let cash = 0;
  let holdings: Pos[] = [];
  const out: Transaction[] = [];
  const steps: Step[] = [];
  const prior = new Map(state.holdings.map((h) => [normalizeSymbol(h.symbol), h]));
  for (const tx of txs) {
    let entry = tx;
    if (tx.type === "split") {
      const held = holdings.find((h) => normalizeSymbol(h.symbol) === normalizeSymbol(tx.symbol ?? ""))?.shares ?? 0;
      if (held <= 0) return { ok: false, at: tx, reason: "the position it splits is gone" };
      entry = { ...tx, shares: held };
    }
    const r = applyLedgerTx<Pos>(cash, holdings, entry as unknown as Record<string, unknown>, (symbol) => {
      const known = prior.get(symbol);
      return {
        id: known?.id ?? newId(),
        name: known?.name ?? nameForSymbol(symbol),
        ...(known?.thesisId ? { thesisId: known.thesisId } : tx.thesisId ? { thesisId: tx.thesisId } : {}),
        createdAt: known?.createdAt ?? tx.createdAt,
        updatedAt: tx.createdAt,
      } as Omit<Pos, "symbol" | "shares" | "avgCost" | "costBasis">;
    });
    if (!r.ok) {
      const reason = r.reason === "insufficient-cash" ? "there wouldn't be enough cash for it" : r.reason === "insufficient-shares" || r.reason === "no-position" ? "you wouldn't hold enough shares for it" : "it would no longer be valid";
      return { ok: false, at: tx, reason };
    }
    cash = r.cash;
    holdings = r.holdings;
    const next: Transaction = { ...entry, cashAfter: Math.max(0, round2(cash)) };
    if (tx.type === "buy" || tx.type === "sell") next.amount = round2((tx.shares ?? 0) * (tx.price ?? 0));
    if (tx.type === "sell") next.realizedGain = r.realizedGain;
    out.push(next);
    steps.push({ cash, holdings });
  }
  return { ok: true, txs: out, steps };
}

const sameHoldings = (a: Pos[], b: Pos[]) => {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((h) => [normalizeSymbol(h.symbol), h.shares]));
  return b.every((h) => Math.abs((m.get(normalizeSymbol(h.symbol)) ?? -1) - h.shares) < 1e-6);
};

/** Cash and shares by symbol just after the last entry at or before `t` (before the first entry: nothing). */
function positionAt(txs: Transaction[], steps: Step[], t: string): { cash: number; shares: Map<string, number> } {
  let k = -1;
  for (let i = 0; i < txs.length; i += 1) if ((txs[i]?.createdAt ?? "") <= t) k = i;
  const step = k >= 0 ? steps[k] : undefined;
  return { cash: step?.cash ?? 0, shares: new Map((step?.holdings ?? []).map((h) => [normalizeSymbol(h.symbol), h.shares])) };
}

/**
 * Re-value the performance points from the edited trade on: each point moves by the change in cash
 * plus the change in shares at that moment's (estimated) price; its time-weighted index is
 * re-chained so later returns stay consistent.
 */
function revalueSnapshots(snapshots: PerfSnapshot[], from: string, before: { txs: Transaction[]; steps: Step[] }, after: { txs: Transaction[]; steps: Step[] }, fallbackPrice: number): PerfSnapshot[] {
  if (!snapshots.some((p) => p.t >= from)) return snapshots;
  const obs = priceObservations(after.txs, [], Date.now());
  const out: PerfSnapshot[] = [];
  let prevOld: PerfSnapshot | null = null;
  for (const p of snapshots) {
    if (p.t < from) {
      out.push(p);
      prevOld = p;
      continue;
    }
    const a = positionAt(before.txs, before.steps, p.t);
    const b = positionAt(after.txs, after.steps, p.t);
    let delta = b.cash - a.cash;
    for (const sym of new Set([...a.shares.keys(), ...b.shares.keys()])) {
      const d = (b.shares.get(sym) ?? 0) - (a.shares.get(sym) ?? 0);
      if (Math.abs(d) < 1e-9) continue;
      const price = estimatePrice(obs.get(sym), Date.parse(p.t)) ?? fallbackPrice;
      delta += d * price;
    }
    const value = Math.max(0, round2(p.value + delta));
    const prevNew = out[out.length - 1];
    let idx = p.idx;
    if (prevNew && prevOld && p.idx && prevOld.idx && prevNew.idx && p.value - p.flow > 0 && prevNew.value > 0) {
      const gOld = p.idx / prevOld.idx;
      const gNew = gOld * ((value - p.flow) / (p.value - p.flow)) * (prevOld.value / prevNew.value);
      if (Number.isFinite(gNew) && gNew > 0) idx = prevNew.idx * gNew;
    }
    out.push({ ...p, value, ...(idx !== undefined ? { idx } : {}) });
    prevOld = p;
  }
  return out;
}

/**
 * Correct a filled buy/sell's shares and fill price, then recompute everything after it.
 * `dayRange` = that market day's low–high for the symbol when known (null = use the ±20% band).
 * Throws a TradeError with a plain-language reason when the edit isn't allowed.
 */
export function editFilledTrade(state: AppState, txId: string, input: TradeEditInput, dayRange: DayRange | null): AppState {
  const tx = state.transactions.find((t) => t.id === txId);
  if (!tx) throw new TradeError("That trade is no longer in your activity list.");
  const block = tradeEditBlock(state, tx);
  if (block) throw new TradeError(block);
  const shares = roundQty(input.shares);
  const price = round2(input.price);
  if (!Number.isFinite(shares) || shares <= 0 || shares > LIMITS.maxShares) throw new TradeError("Enter a positive number of shares.");
  if (!Number.isFinite(price) || price <= 0 || price > LIMITS.maxPrice) throw new TradeError("Enter a fill price above $0.");
  if (shares === tx.shares && price === tx.price) return state;
  const bounds = editPriceBounds(state, tx, dayRange);
  if (price < bounds.low - 0.005 || price > bounds.high + 0.005) {
    throw new TradeError(
      bounds.source === "day-range"
        ? `The fill price has to be within that day's range for ${tx.symbol}: ${formatCurrency(bounds.low)} to ${formatCurrency(bounds.high)}.`
        : `Price data for that day isn't available, so the fill price can move at most ${Math.round(LIMITS.tradeEditBand * 100)}% from the original ${formatCurrency(originalPrice(tx))}: ${formatCurrency(bounds.low)} to ${formatCurrency(bounds.high)}.`,
    );
  }

  // The current history must replay to today's balance, or a recompute can't be trusted.
  const before = replay(state, state.transactions);
  const last = before.ok ? before.steps[before.steps.length - 1] : undefined;
  if (!before.ok || !last || Math.abs(last.cash - state.cash) > 0.011 || !sameHoldings(last.holdings, state.holdings)) {
    throw new TradeError("This account's history doesn't add up to its current balance exactly, so trades can't be recomputed safely. Nothing was changed.");
  }

  const now = nowIso();
  const record = { at: now, shares: tx.shares ?? shares, price: tx.price ?? price, amount: tx.amount, ...(tx.realizedGain !== undefined ? { realizedGain: tx.realizedGain } : {}) };
  const link = linkedOrder(state.orders, tx);
  const edited: Transaction = { ...tx, shares, price, edits: [...(tx.edits ?? []), record].slice(-LIMITS.maxTxEdits), ...(link && !tx.orderId ? { orderId: link.id } : {}) };
  const list = state.transactions.map((t) => (t.id === txId ? edited : t));
  const after = replay(state, list);
  if (!after.ok) {
    throw new TradeError(`That edit can't be saved: ${after.at.id === txId ? "this trade" : describe(after.at)} wouldn't work any more, because ${after.reason}. Nothing was changed.`);
  }
  const end = after.steps[after.steps.length - 1];
  if (!end) throw new TradeError("That edit can't be saved. Nothing was changed.");

  // Positions keep their ids, names, thesis links and dates; their numbers come from the replay.
  const prior = new Map(state.holdings.map((h) => [normalizeSymbol(h.symbol), h]));
  const holdings = end.holdings.map((h) => {
    const p = prior.get(normalizeSymbol(h.symbol));
    return p ? { ...p, shares: h.shares, avgCost: h.avgCost, costBasis: h.costBasis, updatedAt: p.shares === h.shares && p.avgCost === h.avgCost ? p.updatedAt : now } : h;
  });
  const snapshots = revalueSnapshots(state.snapshots, tx.createdAt, before, after, price);
  // Dip tracking measured against the old average cost starts over for positions that changed.
  const changed = new Set(holdings.filter((h) => prior.get(normalizeSymbol(h.symbol))?.avgCost !== h.avgCost).map((h) => h.id));
  const dips = state.dips.filter((d) => holdings.some((h) => h.id === d.holdingId) && !changed.has(d.holdingId));
  const orders = syncFilledOrder(state.orders, tx, shares, price, now);
  const next: AppState = { ...state, cash: Math.max(0, round2(end.cash)), holdings, transactions: after.txs, snapshots, dips, orders };
  return commit({ ...next, reports: refreshReportsAfterEdit(next, tx.createdAt, now) });
}

/**
 * Report cards after a trade edit (Dec 25, 2026): a weekly report card already issued for the week the
 * edited trade was made in is recomputed from the corrected account (grade, score, returns, trades,
 * best/worst, notes) and marked "Updated after trade edit" (`updatedAt`, `updatedReason`). Its coach
 * tip and the date it was first issued stay. A card whose numbers come out the same is left as it was.
 */
export function refreshReportsAfterEdit(state: AppState, tradeAt: string, now: string): AppState["reports"] {
  const key = weekKey(Date.parse(tradeAt));
  if (!state.reports.some((r) => r.week === key)) return state.reports;
  const fresh = buildWeeklyReport(state, key);
  return state.reports.map((r) => {
    if (r.week !== key) return r;
    const same =
      r.grade === fresh.grade &&
      r.score === fresh.score &&
      r.returnPct === fresh.returnPct &&
      r.spyReturnPct === fresh.spyReturnPct &&
      r.trades === fresh.trades &&
      JSON.stringify(r.best) === JSON.stringify(fresh.best) &&
      JSON.stringify(r.worst) === JSON.stringify(fresh.worst);
    if (same) return r;
    return { ...r, grade: fresh.grade, score: fresh.score, returnPct: fresh.returnPct, spyReturnPct: fresh.spyReturnPct, trades: fresh.trades, best: fresh.best, worst: fresh.worst, notes: fresh.notes, updatedAt: now, updatedReason: "trade-edit" as const };
  });
}

/** The filled order linked to this trade: exactly (v8: order.txId / trade.orderId), else, for orders saved before v8, the one best-guess match. */
export function linkedOrder(orders: AppState["orders"], tx: Transaction): AppState["orders"][number] | undefined {
  const exact = orders.find((o) => o.txId === tx.id) ?? (tx.orderId ? orders.find((o) => o.id === tx.orderId) : undefined);
  if (exact) return exact;
  // Fallback for old data only: never an order that is already linked to some trade.
  if (tx.orderId) return undefined;
  const side = tx.type === "buy" ? "buy" : tx.type === "sell" ? "sell" : null;
  const at = Date.parse(tx.createdAt);
  if (!side || !Number.isFinite(at)) return undefined;
  const sym = normalizeSymbol(tx.symbol ?? "");
  const matches = orders.filter(
    (o) =>
      !o.txId &&
      o.status === "filled" &&
      o.side === side &&
      normalizeSymbol(o.symbol) === sym &&
      o.filledAt !== undefined &&
      Math.abs(Date.parse(o.filledAt) - at) <= 5000 &&
      Math.abs((o.fillPrice ?? -1) - (tx.price ?? -2)) < 0.005 &&
      Math.abs(o.shares - (tx.shares ?? -1)) < 1e-6,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * A limit/stop order that filled into this trade keeps the trade's corrected shares and fill price,
 * so the Orders list matches the activity list. The order is found by its exact link (v8); orders
 * saved before v8 fall back to the single filled order with the same symbol and side, filled within a
 * few seconds of the trade at its (pre-edit) shares and price, and get linked by the edit.
 * No order found = orders left as they are.
 */
export function syncFilledOrder(orders: AppState["orders"], tx: Transaction, shares: number, price: number, now: string): AppState["orders"] {
  const match = linkedOrder(orders, tx);
  if (!match) return orders;
  return orders.map((o) => (o.id === match.id ? { ...o, shares, fillPrice: price, txId: tx.id, updatedAt: now } : o));
}

/** "Originally 10 @ $180.00" for the Edited label. */
export function originalSummary(tx: Pick<Transaction, "edits" | "shares" | "price">): string | null {
  const first = tx.edits?.[0];
  if (!first) return null;
  return `Originally ${formatNumber(first.shares)} @ ${formatCurrency(first.price)}`;
}
