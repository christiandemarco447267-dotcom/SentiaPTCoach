import { formatCurrency, formatNumber } from "./format";
import { nameForSymbol } from "./market";
import type { AppState, Holding, Quote } from "./types";
import { LIMITS, normalizeSymbol } from "./validation";
import { applyBuy, applySell, lifetimeRealized, type Rejection } from "./ledger";

export type HoldingValue = {
  id: string;
  symbol: string;
  name: string;
  shares: number;
  avgCost: number;
  price: number;
  hasQuote: boolean;
  marketValue: number;
  costBasis: number;
  gain: number;
  gainPercent: number;
  /** Change since the previous close (the last session's move while the market is closed); 0 without a quote. */
  dayChange: number;
  dayChangePercent: number;
  thesisId?: string;
};

export type PortfolioSummary = {
  cash: number;
  investments: number;
  total: number;
  costBasis: number;
  gain: number;
  gainPercent: number;
  /** Day change of the open positions in dollars and vs. their value at the previous close. */
  dayChange: number;
  dayChangePercent: number;
  holdings: HoldingValue[];
  /**
   * Held symbols with no price right now. Their value is shown at cost, so `total` is not a market
   * value: screens say the price is unknown instead of drawing it as a gain or a loss.
   */
  unpriced: string[];
};

export type AllocationSlice = {
  key: string;
  label: string;
  value: number;
  percent: number;
};

/**
 * Money rounds to cents; share counts and per-share cost basis keep 6 decimals. Rounding shares
 * to cents loses or invents fractional shares on a sell (1.005 − 1 became 0.01). Both helpers
 * live in the shared ledger rules (ledger.ts) so the Worker rounds the same way.
 */
export { round2, roundQty } from "./ledger";
import { round2 } from "./ledger";

export function quoteMap(quotes: Quote[]): Map<string, Quote> {
  const map = new Map<string, Quote>();
  for (const quote of quotes) map.set(normalizeSymbol(quote.symbol), quote);
  return map;
}

export function summarizePortfolio(state: AppState, quotes: Quote[]): PortfolioSummary {
  const prices = quoteMap(quotes);
  const holdings: HoldingValue[] = state.holdings.map((holding) => {
    const quote = prices.get(normalizeSymbol(holding.symbol));
    const hasQuote = Boolean(quote);
    const price = quote ? quote.price : holding.avgCost;
    const marketValue = price * holding.shares;
    const costBasis = holding.avgCost * holding.shares;
    const gain = marketValue - costBasis;
    const gainPercent = costBasis > 0 ? (gain / costBasis) * 100 : 0;
    // Day move from the quote's previous close: this is what keeps changing day to day, even for a
    // position bought at the current price (whose gain vs. cost is still 0) or on a weekend.
    const prevClose = quote && quote.previousClose > 0 ? quote.previousClose : price;
    const dayChange = quote ? (price - prevClose) * holding.shares : 0;
    const dayChangePercent = quote ? (Number.isFinite(quote.changePercent) ? quote.changePercent : prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0) : 0;
    return {
      id: holding.id,
      symbol: holding.symbol,
      name: holding.name,
      shares: holding.shares,
      avgCost: holding.avgCost,
      price,
      hasQuote,
      marketValue,
      costBasis,
      gain,
      gainPercent,
      dayChange,
      dayChangePercent,
      thesisId: holding.thesisId,
    };
  });

  holdings.sort((a, b) => b.marketValue - a.marketValue);

  const investments = holdings.reduce((sum, h) => sum + h.marketValue, 0);
  const costBasis = holdings.reduce((sum, h) => sum + h.costBasis, 0);
  const gain = investments - costBasis;
  const total = state.cash + investments;
  const gainPercent = costBasis > 0 ? (gain / costBasis) * 100 : 0;
  const dayChange = holdings.reduce((sum, h) => sum + h.dayChange, 0);
  const prevValue = holdings.reduce((sum, h) => sum + (h.hasQuote ? h.marketValue - h.dayChange : 0), 0);
  const dayChangePercent = prevValue > 0 ? (dayChange / prevValue) * 100 : 0;

  return {
    cash: state.cash,
    investments,
    total,
    costBasis,
    gain,
    gainPercent,
    dayChange,
    dayChangePercent,
    holdings,
    unpriced: holdings.filter((h) => !h.hasQuote).map((h) => h.symbol),
  };
}

/** "1 price unavailable: shown at what you paid" (null when every holding has a price). */
export function unpricedNote(summary: Pick<PortfolioSummary, "unpriced">): string | null {
  const n = summary.unpriced.length;
  if (n === 0) return null;
  const which = n <= 3 ? ` (${summary.unpriced.join(", ")})` : "";
  return `${n === 1 ? "1 price" : `${n} prices`} unavailable${which}: shown at what you paid, not a market move.`;
}

export function allocationSlices(summary: PortfolioSummary): AllocationSlice[] {
  const total = Math.max(summary.total, 1);
  const slices: AllocationSlice[] = summary.holdings.map((h) => ({
    key: h.id,
    label: h.symbol,
    value: h.marketValue,
    percent: (h.marketValue / total) * 100,
  }));
  if (summary.cash > 0) {
    slices.push({ key: "cash", label: "Cash", value: summary.cash, percent: (summary.cash / total) * 100 });
  }
  return slices.filter((slice) => slice.value > 0).sort((a, b) => b.value - a.value);
}

/** Lifetime realized P/L, including sells that rolled off the 1,000-entry activity list. */
export function realizedPnl(state: Pick<AppState, "transactions"> & { history?: AppState["history"] }): number {
  return lifetimeRealized(state.transactions, state.history);
}

export class TradeError extends Error {}

type TradeResult = { cash: number; holdings: Holding[]; realizedGain: number };

function tradeError(reason: Rejection, symbol: string, state: AppState, input: { shares: number; price: number; fee?: number }): TradeError {
  if (reason === "insufficient-cash") {
    const cost = round2(input.shares * input.price + (input.fee ?? 0));
    return new TradeError(`Not enough cash. This buy costs ${formatCurrency(cost)} but only ${formatCurrency(state.cash)} is available.`);
  }
  if (reason === "no-position") return new TradeError(`You don't hold any ${symbol}.`);
  if (reason === "insufficient-shares") {
    const held = state.holdings.find((h) => normalizeSymbol(h.symbol) === symbol)?.shares ?? 0;
    return new TradeError(`You only hold ${formatNumber(held)} ${symbol}, so you can't sell ${formatNumber(input.shares)}.`);
  }
  if (reason === "max-position") return new TradeError("That would exceed the maximum position size.");
  // The account format allows 200 positions: say so here instead of failing the whole save later.
  if (reason === "too-many-positions") return new TradeError(`You can hold up to ${LIMITS.maxHoldings} different stocks. Sell one before buying ${symbol}.`);
  return new TradeError("Enter a positive number of shares.");
}

function checkInput(input: { shares: number; price: number }) {
  if (!Number.isFinite(input.shares) || input.shares <= 0) {
    throw new TradeError("Enter a positive number of shares.");
  }
  // A fill at $0 would hand out free shares (buy) or throw them away (sell).
  if (!Number.isFinite(input.price) || input.price <= 0 || input.price > LIMITS.maxPrice) {
    throw new TradeError("Enter a price per share above $0.");
  }
}

/** Pure buy (shared ledger rules): merges into an existing lot with weighted-average cost. Throws on insufficient cash. */
export function computeBuy(
  state: AppState,
  input: { symbol: string; shares: number; price: number; fee?: number },
  now: string,
  newId: () => string,
): TradeResult {
  const symbol = normalizeSymbol(input.symbol);
  checkInput(input);
  const r = applyBuy<Holding>(state.cash, state.holdings, { ...input, symbol }, now, (s) => ({ id: newId(), name: nameForSymbol(s), createdAt: now, updatedAt: now }), LIMITS);
  if (!r.ok) throw tradeError(r.reason, symbol, state, input);
  return { cash: r.cash, holdings: r.holdings, realizedGain: 0 };
}

/** Pure sell (shared ledger rules): reduces/removes a lot and realizes P/L. Throws when shares are insufficient. */
export function computeSell(
  state: AppState,
  input: { symbol: string; shares: number; price: number; fee?: number },
  now: string,
): TradeResult {
  const symbol = normalizeSymbol(input.symbol);
  checkInput(input);
  const r = applySell<Holding>(state.cash, state.holdings, { ...input, symbol }, now, LIMITS.maxPrice);
  if (!r.ok) throw tradeError(r.reason, symbol, state, input);
  return { cash: r.cash, holdings: r.holdings, realizedGain: r.realizedGain };
}

export function portfolioSymbols(state: AppState): string[] {
  return state.holdings.map((h) => normalizeSymbol(h.symbol));
}
