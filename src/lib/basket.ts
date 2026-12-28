// Order basket (Dec 28, 2026): line up several trades on the Trade page, review them together and place
// them in one go ("5 GOOGL and 10 MSFT, then check out"). Pure helpers (unit-tested in basket-dec28.test.ts).
//
// Rules:
// - At most BASKET_MAX_LINES lines. Each line is a normal ticket: symbol, side, shares, order type
//   (market / limit / stop) and its price (the optional protective limit for a market order, the
//   trigger price for limit / stop), plus the mood and pre-trade plan the single-order flow collects.
// - Placement order: every SELL line first (in the order listed), then every BUY line (in the order
//   listed), so market-sell proceeds are in cash before the buys need it.
// - Cash pre-check: if the estimated cost of all buy lines (including Realistic-mode slippage and
//   commission) is more than cash now plus the estimated proceeds of the market sell lines, nothing is
//   placed. Limit / stop sells don't count as funding (they may never fill).
// - Each line then goes through exactly the same validation and fill path as a single order. A line
//   that fails doesn't stop the others; it stays in the basket with its reason.
// - Saved on this device only (localStorage, per storage scope like the coach chat). Not synced.
import { slippedPrice, type TradeCosts } from "./realistic";
import { round2 } from "./portfolio";
import { MOODS, type Mood, type TradePlan } from "./types";
import { isValidSymbol, LIMITS, normalizeSymbol } from "./validation";
import { formatCurrency } from "./format";

export const BASKET_MAX_LINES = 10;

export type BasketSide = "buy" | "sell";
export type BasketKind = "market" | "limit" | "stop";

export type BasketLine = {
  id: string;
  symbol: string;
  side: BasketSide;
  kind: BasketKind;
  shares: number;
  /** Market: optional protective limit (live feed) or the fill price (simulated feed). Limit / stop: the trigger price. */
  price?: number;
  mood?: Mood;
  plan?: TradePlan;
  addedAt: string;
};

export type LineEstimate = {
  /** Price per share used for the estimate (after slippage for market orders), or null when no price is known yet. */
  price: number | null;
  /** Cost (buy, incl. commission) or proceeds (sell, after commission); null when no price is known. */
  amount: number | null;
};

export type BasketTotals = {
  buys: number;
  sells: number;
  /** Proceeds of market sells only: the part of `sells` that can fund buys right away. */
  fundingSells: number;
  cashAfter: number;
  /** Lines with no price yet (no quote and no typed price); left out of the totals. */
  unpriced: number;
};

export function basketKey(scope: string): string {
  return `sentia.basket.v1:${scope}`;
}

/** The price a line would be estimated at before costs: the market quote for a market order (or the typed price on the simulated feed), else its trigger price. */
export function linePrice(line: Pick<BasketLine, "kind" | "price">, quotePrice: number | undefined, liveFeed: boolean): number | null {
  if (line.kind !== "market") return line.price && line.price > 0 ? line.price : null;
  if (liveFeed) return quotePrice && quotePrice > 0 ? quotePrice : null;
  return line.price && line.price > 0 ? line.price : quotePrice && quotePrice > 0 ? quotePrice : null;
}

/**
 * Estimated cost / proceeds of one line. `costs` are the Realistic-mode costs for that kind of order
 * (realisticCosts(state, "market" | "order")): market orders pay slippage + commission, limit / stop
 * orders the commission only (same as the ledger).
 */
export function estimateLine(line: BasketLine, quotePrice: number | undefined, liveFeed: boolean, costs: TradeCosts | null): LineEstimate {
  const base = linePrice(line, quotePrice, liveFeed);
  if (base === null) return { price: null, amount: null };
  const px = line.kind === "market" && costs ? slippedPrice(base, line.side, costs.slippagePct) : base;
  const fee = costs?.fee && costs.fee > 0 ? costs.fee : 0;
  const gross = line.shares * px;
  return { price: px, amount: round2(line.side === "buy" ? gross + fee : Math.max(0, gross - fee)) };
}

export function basketTotals(lines: readonly BasketLine[], estimates: readonly LineEstimate[], cash: number): BasketTotals {
  let buys = 0;
  let sells = 0;
  let fundingSells = 0;
  let unpriced = 0;
  lines.forEach((line, i) => {
    const amt = estimates[i]?.amount;
    if (amt === null || amt === undefined) {
      unpriced += 1;
      return;
    }
    if (line.side === "buy") buys += amt;
    else {
      sells += amt;
      if (line.kind === "market") fundingSells += amt;
    }
  });
  buys = round2(buys);
  sells = round2(sells);
  fundingSells = round2(fundingSells);
  return { buys, sells, fundingSells, cashAfter: round2(cash + sells - buys), unpriced };
}

/** The message that blocks "Place all" when the buys can't be paid for, or null when cash covers them. */
export function cashPrecheck(totals: BasketTotals, cash: number): string | null {
  const available = round2(cash + totals.fundingSells);
  if (totals.buys <= available + 1e-9) return null;
  const short = round2(totals.buys - available);
  const from = totals.fundingSells > 0 ? `${formatCurrency(cash)} cash plus ${formatCurrency(totals.fundingSells)} from market sells` : `${formatCurrency(cash)} cash`;
  return `Not enough cash for this basket. The buys come to about ${formatCurrency(totals.buys)} but you have ${from} (${formatCurrency(short)} short). Lower some quantities or remove a line. Nothing was placed.`;
}

/** Sells first (listed order), then buys (listed order). */
export function placementOrder<T extends Pick<BasketLine, "side">>(lines: readonly T[]): T[] {
  return [...lines.filter((l) => l.side === "sell"), ...lines.filter((l) => l.side === "buy")];
}

export type LineOutcome = { status: "filled" | "pending"; detail: string };
export type LineResult = { line: BasketLine; status: "filled" | "pending" | "failed"; detail: string };

/**
 * Place every line in placement order through `place` (the same path a single order takes). A line whose
 * `place` throws is recorded as failed with the error's message and the rest still go through.
 */
export function placeBasket(lines: readonly BasketLine[], place: (line: BasketLine) => LineOutcome): LineResult[] {
  return placementOrder(lines).map((line) => {
    try {
      const out = place(line);
      return { line, status: out.status, detail: out.detail };
    } catch (err) {
      return { line, status: "failed", detail: err instanceof Error && err.message ? err.message : "Could not be placed." };
    }
  });
}

/** The basket after placing: failed lines stay (in their original order), placed ones leave. */
export function remainingAfter(lines: readonly BasketLine[], results: readonly LineResult[]): BasketLine[] {
  const failed = new Set(results.filter((r) => r.status === "failed").map((r) => r.line.id));
  return lines.filter((l) => failed.has(l.id));
}

/** A fresh id and timestamp for a new line. */
export function basketLineStamp(now: number = Date.now()): Pick<BasketLine, "id" | "addedAt"> {
  return { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, addedAt: new Date(now).toISOString() };
}

/** Add a line (refused past the cap). */
export function addLine(lines: readonly BasketLine[], line: BasketLine): BasketLine[] {
  if (lines.length >= BASKET_MAX_LINES) throw new Error(`The basket holds up to ${BASKET_MAX_LINES} trades. Place or remove some first.`);
  return [...lines, line];
}

function cleanPlan(p: unknown): TradePlan | undefined {
  if (!p || typeof p !== "object") return undefined;
  const o = p as Record<string, unknown>;
  if (typeof o.why !== "string" || typeof o.exit !== "string" || typeof o.risk !== "number" || !Number.isFinite(o.risk) || o.risk < 0) return undefined;
  return { why: o.why.slice(0, LIMITS.planTextMax), exit: o.exit.slice(0, LIMITS.planTextMax), risk: o.risk };
}

/** Read a saved basket; anything malformed is dropped line by line (never throws). */
export function parseBasket(raw: string | null | undefined): BasketLine[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: BasketLine[] = [];
  for (const item of data) {
    if (out.length >= BASKET_MAX_LINES) break;
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const symbol = typeof o.symbol === "string" ? normalizeSymbol(o.symbol) : "";
    if (!isValidSymbol(symbol)) continue;
    if (o.side !== "buy" && o.side !== "sell") continue;
    if (o.kind !== "market" && o.kind !== "limit" && o.kind !== "stop") continue;
    if (typeof o.shares !== "number" || !Number.isFinite(o.shares) || o.shares <= 0 || o.shares > LIMITS.maxShares) continue;
    const price = typeof o.price === "number" && Number.isFinite(o.price) && o.price > 0 && o.price <= LIMITS.maxPrice ? o.price : undefined;
    if (o.kind !== "market" && price === undefined) continue;
    const line: BasketLine = {
      id: typeof o.id === "string" && o.id ? o.id.slice(0, 40) : `b${out.length}-${symbol}`,
      symbol,
      side: o.side,
      kind: o.kind,
      shares: o.shares,
      addedAt: typeof o.addedAt === "string" ? o.addedAt.slice(0, 40) : new Date(0).toISOString(),
    };
    if (price !== undefined) line.price = price;
    if (typeof o.mood === "string" && (MOODS as readonly string[]).includes(o.mood)) line.mood = o.mood as Mood;
    const plan = o.side === "buy" ? cleanPlan(o.plan) : undefined;
    if (plan) line.plan = plan;
    out.push(line);
  }
  return out;
}

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadBasket(storage: KV | null | undefined, scope: string): BasketLine[] {
  try {
    return parseBasket(storage?.getItem(basketKey(scope)));
  } catch {
    return [];
  }
}

export function saveBasket(storage: KV | null | undefined, scope: string, lines: readonly BasketLine[]): void {
  try {
    if (!storage) return;
    if (lines.length === 0) storage.removeItem(basketKey(scope));
    else storage.setItem(basketKey(scope), JSON.stringify(lines.slice(0, BASKET_MAX_LINES)));
  } catch {
    // Storage full or blocked: the basket still works for this visit.
  }
}
