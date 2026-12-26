// Pending limit / stop orders and the fill engine (pure; unit-tested).
//
// Orders are validated when placed (and when edited), but cash and shares are NOT reserved:
// they are re-checked at fill time through the normal buy/sell logic. An order
// that can no longer be honoured is marked "rejected" and a note is written to
// the ledger, so nothing ever happens silently.
import { formatCurrency, formatNumber } from "./format";
import { quoteMap, round2, TradeError } from "./portfolio";
import { realisticCosts } from "./realistic";
import { buy, cleanPlan, commit, newId, nowIso, pushTransaction, sell } from "./storage";
import type { AppState, PendingOrder, Quote, TradePlan, Transaction } from "./types";
import { isTradableSymbol, isValidSymbol, LIMITS, normalizeSymbol } from "./validation";

export type OrderSide = PendingOrder["side"];
export type OrderType = PendingOrder["type"];

export type OrderInput = {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  shares: number;
  triggerPrice: number;
  /** Pre-trade checklist answers (buys only); carried onto the buy when the order fills. */
  plan?: TradePlan;
};

/** Human label: "Buy limit", "Sell stop", … */
export function orderLabel(order: Pick<PendingOrder, "side" | "type">): string {
  return `${order.side === "buy" ? "Buy" : "Sell"} ${order.type}`;
}

/** Plain-English trigger condition, e.g. "fills at or below $180.00". */
export function orderCondition(order: Pick<PendingOrder, "side" | "type" | "triggerPrice">): string {
  const price = formatCurrency(order.triggerPrice);
  const below = isTriggerBelow(order);
  if (order.type === "limit") return `fills at ${price} or ${below ? "lower" : "higher"}`;
  return `triggers at ${price} or ${below ? "lower" : "higher"}`;
}

/** Buy-limit and sell-stop wait for the price to fall; sell-limit and buy-stop wait for it to rise. */
function isTriggerBelow(order: Pick<PendingOrder, "side" | "type">): boolean {
  return (order.side === "buy" && order.type === "limit") || (order.side === "sell" && order.type === "stop");
}

/** Is this order marketable at `price`? */
export function shouldFill(order: Pick<PendingOrder, "side" | "type" | "triggerPrice">, price: number): boolean {
  if (!Number.isFinite(price) || price <= 0) return false;
  return isTriggerBelow(order) ? price <= order.triggerPrice + 1e-9 : price >= order.triggerPrice - 1e-9;
}

function pruneOrders(orders: PendingOrder[]): PendingOrder[] {
  if (orders.length <= LIMITS.maxOrders) return orders;
  // Drop the oldest closed orders first; open orders are never pruned.
  const overflow = orders.length - LIMITS.maxOrders;
  let dropped = 0;
  return orders.filter((o) => {
    if (dropped < overflow && o.status !== "open") {
      dropped += 1;
      return false;
    }
    return true;
  });
}

/** The checks shared by placing and editing an order (same messages either way). Returns the normalized symbol. */
function checkOrder(state: AppState, input: Pick<OrderInput, "symbol" | "side" | "type" | "shares" | "triggerPrice">): string {
  const symbol = normalizeSymbol(input.symbol);
  if (!isValidSymbol(symbol)) throw new TradeError("Enter a valid ticker symbol.");
  // F29: an order needs a price the service can provide (an older holding can still be sold).
  if (!isTradableSymbol(symbol) && !state.holdings.some((h) => normalizeSymbol(h.symbol) === symbol)) {
    throw new TradeError("Prices aren't available for that ticker. Use a US ticker like AAPL or BRK.B.");
  }
  if (!Number.isFinite(input.shares) || input.shares <= 0 || input.shares > LIMITS.maxShares) {
    throw new TradeError("Enter a positive number of shares.");
  }
  if (!Number.isFinite(input.triggerPrice) || input.triggerPrice <= 0 || input.triggerPrice > LIMITS.maxPrice) {
    throw new TradeError(`Enter a valid ${input.type} price.`);
  }
  if (input.side === "buy") {
    const cost = round2(input.shares * input.triggerPrice);
    if (cost > state.cash + 1e-9) {
      throw new TradeError(
        `Not enough cash. At ${formatCurrency(input.triggerPrice)} this order costs ${formatCurrency(cost)} but only ${formatCurrency(state.cash)} is available.`,
      );
    }
  } else {
    const held = state.holdings.find((h) => normalizeSymbol(h.symbol) === symbol);
    if (!held) throw new TradeError(`You don't hold any ${symbol}.`);
    if (input.shares > held.shares + 1e-9) {
      throw new TradeError(`You only hold ${formatNumber(held.shares)} ${symbol}.`);
    }
  }
  return symbol;
}

export function placeOrder(state: AppState, input: OrderInput): AppState {
  const symbol = checkOrder(state, input);
  const open = state.orders.filter((o) => o.status === "open");
  if (open.length >= 50) throw new TradeError("You already have 50 open orders. Cancel some first.");

  const now = nowIso();
  const order: PendingOrder = {
    id: newId(),
    symbol,
    side: input.side,
    type: input.type,
    shares: input.shares,
    triggerPrice: round2(input.triggerPrice),
    status: "open",
    createdAt: now,
    updatedAt: now,
  };
  const plan = input.side === "buy" ? cleanPlan(input.plan) : null;
  if (plan) order.plan = plan;
  return commit({ ...state, orders: pruneOrders([...state.orders, order]) });
}

/** What can change on an open order: its size, its price and whether it is a limit or a stop. The side and ticker stay. */
export type OrderEdit = { shares: number; triggerPrice: number; type: OrderType };

/** One-line description used in notes: "Buy limit 10 AAPL @ $180.00". */
export function orderSummary(order: Pick<PendingOrder, "side" | "type" | "shares" | "symbol" | "triggerPrice">): string {
  return `${orderLabel(order)} ${formatNumber(order.shares)} ${order.symbol} @ ${formatCurrency(order.triggerPrice)}`;
}

/** Notes written to the activity list when an order is edited start with this (shown as "Edited", not "No fill"). */
export const ORDER_EDIT_NOTE_PREFIX = "Order edited:";

export function isOrderEditNote(tx: Pick<Transaction, "type" | "note">): boolean {
  return tx.type === "order" && tx.note.startsWith(ORDER_EDIT_NOTE_PREFIX);
}

/**
 * Change an OPEN order (Dec 25, 2026). The new size and price pass the same checks as placing an
 * order (cash for a buy, shares held for a sell, the shared limits); filled, canceled and rejected
 * orders can't be edited. Keeps the order's place in the fill queue (createdAt), stamps updatedAt
 * and editedAt, and writes an informational note to the activity list (moves no money).
 * Returns the same state when nothing changed.
 */
export function editOrder(state: AppState, id: string, edit: OrderEdit): AppState {
  const target = state.orders.find((o) => o.id === id);
  if (!target) throw new TradeError("That order no longer exists.");
  if (target.status !== "open") throw new TradeError(`This order is already ${target.status === "cancelled" ? "canceled" : target.status} and can't be edited.`);
  if (edit.type !== "limit" && edit.type !== "stop") throw new TradeError("Choose Limit or Stop.");
  checkOrder(state, { symbol: target.symbol, side: target.side, type: edit.type, shares: edit.shares, triggerPrice: edit.triggerPrice });
  const triggerPrice = round2(edit.triggerPrice);
  if (edit.shares === target.shares && triggerPrice === target.triggerPrice && edit.type === target.type) return state;
  const now = nowIso();
  const updated: PendingOrder = { ...target, shares: edit.shares, triggerPrice, type: edit.type, updatedAt: now, editedAt: now };
  const note: Transaction = {
    id: newId(),
    type: "order",
    symbol: target.symbol,
    shares: updated.shares,
    price: updated.triggerPrice,
    amount: 0,
    cashAfter: state.cash,
    note: `${ORDER_EDIT_NOTE_PREFIX} ${orderSummary(target)} → ${orderSummary(updated)}`.slice(0, LIMITS.txNoteMax),
    createdAt: now,
  };
  return commit({
    ...state,
    orders: state.orders.map((o) => (o.id === id ? updated : o)),
    transactions: pushTransaction(state.transactions, note),
  });
}

export function cancelOrder(state: AppState, id: string): AppState {
  const target = state.orders.find((o) => o.id === id);
  if (!target || target.status !== "open") return state;
  const now = nowIso();
  return commit({
    ...state,
    orders: state.orders.map((o) => (o.id === id ? { ...o, status: "cancelled", updatedAt: now } : o)),
  });
}

/** Remove filled / cancelled / rejected orders from the list. */
export function clearClosedOrders(state: AppState): AppState {
  if (!state.orders.some((o) => o.status !== "open")) return state;
  return commit({ ...state, orders: state.orders.filter((o) => o.status === "open") });
}

export type FillEvent =
  | { kind: "filled"; order: PendingOrder; price: number }
  | { kind: "rejected"; order: PendingOrder; price: number; reason: string };

/**
 * Check every open order against the latest quotes and execute the ones whose
 * condition is met, oldest first, through the normal buy/sell logic. Fills are
 * at the current market price (a marketable limit fills at the market, which is
 * at or better than the limit). Returns the same state object when nothing fills.
 */
export function runFillEngine(state: AppState, quotes: Quote[]): { state: AppState; events: FillEvent[] } {
  const open = state.orders.filter((o) => o.status === "open");
  if (open.length === 0 || quotes.length === 0) return { state, events: [] };
  const prices = quoteMap(quotes);
  const events: FillEvent[] = [];
  let next = state;

  const ordered = [...open].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const order of ordered) {
    const quote = prices.get(normalizeSymbol(order.symbol));
    if (!quote || !shouldFill(order, quote.price)) continue;
    const price = quote.price;
    const desc = `${orderLabel(order)} ${formatNumber(order.shares)} ${order.symbol} @ ${formatCurrency(order.triggerPrice)}`;
    try {
      // v8: the trade records this order's id and the order records the trade's (exact link for trade
      // edits). Realistic mode adds its commission (no slippage: the order fills at the market price).
      const costs = realisticCosts(next, "order");
      const meta = { orderId: order.id, ...(costs ? { costs } : {}) };
      const traded =
        order.side === "buy"
          ? buy(next, { symbol: order.symbol, shares: order.shares, price }, `${desc} filled`, order.plan ? { ...meta, plan: order.plan } : meta)
          : sell(next, { symbol: order.symbol, shares: order.shares, price }, `${desc} filled`, meta);
      const tx = traded.transactions.at(-1);
      const at = nowIso();
      const filled: PendingOrder = { ...order, status: "filled", filledAt: at, fillPrice: price, updatedAt: at, ...(tx && tx.orderId === order.id ? { txId: tx.id } : {}) };
      next = { ...traded, orders: traded.orders.map((o) => (o.id === order.id ? filled : o)) };
      events.push({ kind: "filled", order: filled, price });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Order could not be filled.";
      const at = nowIso();
      const rejected: PendingOrder = { ...order, status: "rejected", reason: reason.slice(0, LIMITS.orderReasonMax), updatedAt: at };
      const note: Transaction = {
        id: newId(),
        type: "order",
        symbol: order.symbol,
        shares: order.shares,
        price,
        amount: 0,
        cashAfter: next.cash,
        note: `${desc} rejected: ${reason}`.slice(0, LIMITS.txNoteMax),
        createdAt: at,
      };
      next = {
        ...next,
        orders: next.orders.map((o) => (o.id === order.id ? rejected : o)),
        transactions: pushTransaction(next.transactions, note),
      };
      events.push({ kind: "rejected", order: rejected, price, reason });
    }
  }

  return events.length ? { state: commit(next), events } : { state, events };
}
