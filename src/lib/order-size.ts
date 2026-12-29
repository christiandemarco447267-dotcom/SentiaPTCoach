// Order sizing on the Trade form (Dec 28, 2026): "buy in dollars", the Max button and the "Size it"
// fill. Pure helpers (unit-tested in order-size-dec28.test.ts).
//
// Rules:
// - Whole shares only. Sentia has no fractional-share setting, so a dollar amount or Max is rounded
//   DOWN to whole shares and the rest is shown as leftover. (The position sizer keeps its own
//   4-decimal math; its "Use this size" is only capped by what the cash pays for.)
// - The price is the one the order would use: the live quote for a live market order, otherwise the
//   typed limit / stop / market price.
// - Realistic mode is included exactly the way the ledger charges it: market orders fill at the
//   slipped price (rounded to cents) and every trade pays the commission; limit / stop orders pay
//   only the commission. A buy's cost is round2(shares × fill + fee), so a dollar buy never costs
//   more than the amount and Max never asks for more than the cash.
// - A sell for a dollar amount sells the whole shares whose proceeds (after costs) come closest to
//   the amount without going over, capped at the shares held. Max on a sell is every share held.
// - Open orders don't reserve cash or shares in Sentia (they are re-checked when they fill), so they
//   don't lower Max; friend leagues pause Realistic mode, which the caller's costs already reflect.
import { slippedPrice, type TradeCosts } from "./realistic";
import { round2 } from "./portfolio";

export type SizeSide = "buy" | "sell";

/** The most shares one position may hold (the ledger's limit). */
export const MAX_POSITION_SHARES = 1_000_000_000;

/** Price per share the ledger fills at after Realistic-mode slippage (market orders only; costs is null when off). */
export function fillPrice(price: number, side: SizeSide, costs: TradeCosts | null): number {
  if (!costs) return price;
  return slippedPrice(price, side, costs.slippagePct);
}

/** Cash a buy takes (incl. commission) or a sale brings in (after commission), as the ledger books it. */
export function tradeAmount(shares: number, price: number, side: SizeSide, costs: TradeCosts | null): number {
  const fill = fillPrice(price, side, costs);
  const fee = costs?.fee ?? 0;
  return side === "buy" ? round2(shares * fill + fee) : round2(shares * fill - fee);
}

export type DollarSize = {
  /** Whole shares the amount buys (or sells); 0 when it doesn't reach one share. */
  shares: number;
  /** Price per share used (after slippage for market orders). */
  fill: number;
  /** What those shares cost (buy, incl. commission) or bring in (sell, after commission). */
  amount: number;
  /** The part of the dollar amount that isn't used (≥ 0). */
  leftover: number;
  /** A sell was capped at the shares held. */
  cappedAtHeld: boolean;
};

const valid = (n: number) => Number.isFinite(n) && n > 0;

/**
 * Whole shares for a dollar amount. Buys: the most shares whose cost (incl. costs) is ≤ amount.
 * Sells: the most shares whose proceeds (after costs) are ≤ amount, capped at `held`.
 * Returns null when the amount or price isn't usable.
 */
export function sharesForDollars(input: {
  amount: number;
  price: number;
  side: SizeSide;
  costs: TradeCosts | null;
  /** Shares held (sells only). */
  held?: number;
  /** Shares already held of this ticker (buys only), so a buy never passes the position limit. */
  alreadyHeld?: number;
}): DollarSize | null {
  const { amount, price, side, costs } = input;
  if (!valid(amount) || !valid(price)) return null;
  const fill = fillPrice(price, side, costs);
  if (!valid(fill)) return null;
  const fee = costs?.fee ?? 0;
  let n: number;
  let cappedAtHeld = false;
  if (side === "buy") {
    n = Math.max(0, Math.floor((amount - fee) / fill));
    // Floating point and cent rounding: step down until it fits, then up while the next share still fits.
    while (n > 0 && tradeAmount(n, price, side, costs) > amount + 1e-9) n -= 1;
    while (tradeAmount(n + 1, price, side, costs) <= amount + 1e-9 && n + 1 <= MAX_POSITION_SHARES) n += 1;
    const room = Math.max(0, Math.floor(MAX_POSITION_SHARES - (input.alreadyHeld ?? 0)));
    n = Math.min(n, room);
  } else {
    n = Math.max(0, Math.floor((amount + fee) / fill));
    while (n > 0 && tradeAmount(n, price, side, costs) > amount + 1e-9) n -= 1;
    while (tradeAmount(n + 1, price, side, costs) <= amount + 1e-9) n += 1;
    const held = input.held !== undefined && Number.isFinite(input.held) ? Math.max(0, input.held) : 0;
    if (n > held) {
      // More than the position is worth: sell all of it (a fractional lot is sold whole).
      n = held;
      cappedAtHeld = true;
    }
  }
  const used = n > 0 ? tradeAmount(n, price, side, costs) : 0;
  // A sale whose fee is larger than its value brings in nothing.
  const amountOut = Math.max(0, used);
  return { shares: n, fill, amount: amountOut, leftover: Math.max(0, round2(amount - amountOut)), cappedAtHeld };
}

export type MaxSize = { shares: number; reason: "cash" | "held" | "none" | "limit" };

/**
 * The Max button. Buy: the most whole shares the cash pays for at this price, incl. Realistic costs.
 * Sell: every share held (fractional lots included).
 */
export function maxShares(input: {
  side: SizeSide;
  cash: number;
  price: number | null;
  costs: TradeCosts | null;
  held: number;
}): MaxSize {
  if (input.side === "sell") {
    const held = Number.isFinite(input.held) ? Math.max(0, input.held) : 0;
    return held > 0 ? { shares: held, reason: "held" } : { shares: 0, reason: "none" };
  }
  if (input.price === null || !valid(input.price) || !Number.isFinite(input.cash) || input.cash <= 0) return { shares: 0, reason: "none" };
  const r = sharesForDollars({ amount: input.cash, price: input.price, side: "buy", costs: input.costs, alreadyHeld: input.held });
  if (!r || r.shares <= 0) return { shares: 0, reason: "none" };
  const room = Math.max(0, Math.floor(MAX_POSITION_SHARES - input.held));
  return { shares: r.shares, reason: r.shares >= room ? "limit" : "cash" };
}

/**
 * "Use this size" from the position sizer: the sizer's shares (4 decimals, risk never exceeded),
 * capped at what the cash pays for once Realistic costs are added.
 */
export function sizerFill(input: { sizerShares: number; cash: number; price: number; costs: TradeCosts | null }): number {
  const { sizerShares, cash, price, costs } = input;
  if (!valid(sizerShares) || !valid(price)) return 0;
  if (tradeAmount(sizerShares, price, "buy", costs) <= cash + 1e-9) return sizerShares;
  const fill = fillPrice(price, "buy", costs);
  const fee = costs?.fee ?? 0;
  let n = Math.max(0, Math.floor(((cash - fee) / fill) * 10_000) / 10_000);
  while (n > 0 && tradeAmount(n, price, "buy", costs) > cash + 1e-9) n = Math.max(0, Math.round((n - 0.0001) * 10_000) / 10_000);
  return Math.min(n, sizerShares);
}
