// Dec 28, 2026: buy in dollars, the Max button, the "Size it" fill and pull to refresh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fillPrice, maxShares, MAX_POSITION_SHARES, sharesForDollars, sizerFill, tradeAmount } from "./order-size";
import { positionSize } from "./position-size";
import { computeBuy, computeSell } from "./portfolio";
import { slippedPrice } from "./realistic";
import { allFaqEntries } from "./faq";
import { PULL_MAX, PULL_THRESHOLD, pullDistance, pullIntent, pullRefreshOn, shouldRefresh } from "./pull-refresh";
import type { AppState } from "./types";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const slip = { fee: 0, slippagePct: 0.05 };
const slipFee = { fee: 1, slippagePct: 0.05 };
const feeOnly = { fee: 2.5, slippagePct: 0 };

/** The real ledger, so "never exceeds" is checked against what a buy actually costs. */
function ledgerCost(shares: number, price: number, costs: { fee: number; slippagePct: number } | null, cash = 1e9): number {
  const state = { cash, holdings: [] } as unknown as AppState;
  const px = costs ? slippedPrice(price, "buy", costs.slippagePct) : price;
  const r = computeBuy(state, { symbol: "AAPL", shares, price: px, ...(costs?.fee ? { fee: costs.fee } : {}) }, "2026-12-28T15:00:00Z", () => "id");
  return Math.round((cash - r.cash) * 100) / 100;
}

test("dollars → whole shares, no costs: rounds down and shows the leftover", () => {
  const r = sharesForDollars({ amount: 1000, price: 344, side: "buy", costs: null });
  assert.ok(r);
  assert.equal(r.shares, 2);
  assert.equal(r.amount, 688);
  assert.equal(r.leftover, 312);
  assert.equal(r.fill, 344);
  // Exactly enough for 3.
  assert.equal(sharesForDollars({ amount: 1032, price: 344, side: "buy", costs: null })?.shares, 3);
  // Not enough for one.
  const none = sharesForDollars({ amount: 100, price: 344, side: "buy", costs: null });
  assert.equal(none?.shares, 0);
  assert.equal(none?.leftover, 100);
  // Unusable inputs.
  assert.equal(sharesForDollars({ amount: 0, price: 10, side: "buy", costs: null }), null);
  assert.equal(sharesForDollars({ amount: 10, price: NaN, side: "buy", costs: null }), null);
});

test("dollars → shares includes Realistic slippage + commission, and never costs more than the amount", () => {
  // 3 × 344 = 1032 but with 0.05% slippage the fill is 344.17 → 3 shares cost 1032.51 > 1032.
  const r = sharesForDollars({ amount: 1032, price: 344, side: "buy", costs: slip });
  assert.equal(r?.fill, 344.17);
  assert.equal(r?.shares, 2);
  // Commission is part of the cost.
  const f = sharesForDollars({ amount: 1033.51, price: 344, side: "buy", costs: slipFee });
  assert.equal(f?.shares, 3);
  assert.equal(f?.amount, 1033.51);
  assert.equal(sharesForDollars({ amount: 1033.5, price: 344, side: "buy", costs: slipFee })?.shares, 2);
  // Limit / stop: commission only, at the order's price.
  assert.equal(sharesForDollars({ amount: 102.5, price: 50, side: "buy", costs: feeOnly })?.shares, 2);
  assert.equal(sharesForDollars({ amount: 102.49, price: 50, side: "buy", costs: feeOnly })?.shares, 1);
  // Sweep: the ledger never charges more than the typed amount, and one more share would go over.
  for (const price of [0.37, 1.01, 9.99, 33.33, 187.45, 344, 1234.56]) {
    for (const amount of [5, 99.99, 250, 1000, 4321.09, 25000]) {
      for (const costs of [null, slip, slipFee, feeOnly]) {
        const s = sharesForDollars({ amount, price, side: "buy", costs });
        assert.ok(s);
        if (s.shares > 0) assert.ok(ledgerCost(s.shares, price, costs) <= amount + 1e-9, `${amount} @ ${price}`);
        assert.ok(tradeAmount(s.shares + 1, price, "buy", costs) > amount, `one more share fits: ${amount} @ ${price}`);
        assert.equal(s.amount, s.shares > 0 ? ledgerCost(s.shares, price, costs) : 0);
      }
    }
  }
});

test("dollars on a sell: proceeds after costs up to the amount, capped at the shares held", () => {
  const r = sharesForDollars({ amount: 1000, price: 344, side: "sell", costs: null, held: 10 });
  assert.equal(r?.shares, 2);
  assert.equal(r?.cappedAtHeld, false);
  // Slippage lowers the sale price; the fee comes off the proceeds.
  const s = sharesForDollars({ amount: 1030, price: 344, side: "sell", costs: slipFee, held: 10 });
  assert.equal(s?.fill, slippedPrice(344, "sell", 0.05));
  assert.equal(s?.shares, 2);
  assert.ok((s?.amount ?? 0) <= 1030);
  // More than the position is worth: all of it.
  const all = sharesForDollars({ amount: 1_000_000, price: 344, side: "sell", costs: null, held: 2.5 });
  assert.equal(all?.shares, 2.5);
  assert.equal(all?.cappedAtHeld, true);
});

test("Max on a buy: most whole shares the cash pays for, Realistic costs included", () => {
  assert.deepEqual(maxShares({ side: "buy", cash: 25000, price: 344, costs: null, held: 0 }), { shares: 72, reason: "cash" });
  const m = maxShares({ side: "buy", cash: 25000, price: 344, costs: slipFee, held: 0 });
  assert.equal(m.shares, 72);
  assert.ok(ledgerCost(m.shares, 344, slipFee) <= 25000);
  // A case where costs take one share away: 3 × 100 = 300 exactly, slippage pushes it over.
  assert.equal(maxShares({ side: "buy", cash: 300, price: 100, costs: null, held: 0 }).shares, 3);
  assert.equal(maxShares({ side: "buy", cash: 300, price: 100, costs: slip, held: 0 }).shares, 2);
  // Nothing affordable / no price.
  assert.equal(maxShares({ side: "buy", cash: 50, price: 344, costs: null, held: 0 }).shares, 0);
  assert.equal(maxShares({ side: "buy", cash: 5000, price: null, costs: null, held: 0 }).reason, "none");
  // The ledger accepts the Max buy.
  const state = { cash: 300, holdings: [] } as unknown as AppState;
  assert.doesNotThrow(() => computeBuy(state, { symbol: "AAPL", shares: 2, price: fillPrice(100, "buy", slip) }, "2026-12-28T15:00:00Z", () => "id"));
  // Position limit.
  assert.equal(maxShares({ side: "buy", cash: 1e12, price: 0.01, costs: null, held: MAX_POSITION_SHARES - 5 }).shares, 5);
});

test("Max on a sell: every share held (fractional lots too), and the ledger accepts it", () => {
  assert.deepEqual(maxShares({ side: "sell", cash: 0, price: 344, costs: null, held: 7.25 }), { shares: 7.25, reason: "held" });
  assert.deepEqual(maxShares({ side: "sell", cash: 0, price: null, costs: null, held: 0 }), { shares: 0, reason: "none" });
  const state = { cash: 0, holdings: [{ symbol: "AAPL", shares: 7.25, avgCost: 300, costBasis: 2175 }] } as unknown as AppState;
  const r = computeSell(state, { symbol: "AAPL", shares: 7.25, price: 344 }, "2026-12-28T15:00:00Z");
  assert.equal(r.holdings.length, 0);
});

test("Size it: the sizer's shares fill the quantity, capped at what the cash pays for incl. costs", () => {
  const sized = positionSize({ account: 50000, riskPct: 1, entry: 100, stop: 95 });
  assert.ok(sized.ok);
  assert.equal(sized.shares, 100);
  // Plenty of cash: the sizer's number unchanged.
  assert.equal(sizerFill({ sizerShares: sized.shares, cash: 50000, price: 100, costs: slipFee }), 100);
  // Cash for fewer: capped (4 decimals), and the capped buy fits the cash on the ledger.
  const capped = sizerFill({ sizerShares: 100, cash: 5000, price: 100, costs: slipFee });
  assert.ok(capped < 100 && capped > 49);
  assert.ok(tradeAmount(capped, 100, "buy", slipFee) <= 5000);
  assert.ok(tradeAmount(capped + 0.0001, 100, "buy", slipFee) > 5000 - 0.005);
  assert.ok(Math.abs(capped * 10_000 - Math.round(capped * 10_000)) < 1e-6, "4 decimals at most");
  // Fractional sizer results pass through.
  assert.equal(sizerFill({ sizerShares: 12.3456, cash: 1e6, price: 10, costs: null }), 12.3456);
  assert.equal(sizerFill({ sizerShares: 0, cash: 1e6, price: 10, costs: null }), 0);
});

test("pull to refresh: only on Home, Portfolio, Trade and Watchlist; damped, needs a clear downward pull", () => {
  for (const p of ["/app", "/app/", "/app/portfolio/", "/app/trade", "/app/watchlist/"]) assert.ok(pullRefreshOn(p), p);
  for (const p of ["/", "/app/settings/", "/app/markets", "/faq/", null]) assert.ok(!pullRefreshOn(p), String(p));
  assert.equal(pullDistance(-20), 0);
  assert.equal(pullDistance(100), 50);
  assert.equal(pullDistance(1000), PULL_MAX);
  assert.equal(pullIntent(2, 3), null);
  assert.equal(pullIntent(0, -20), false);
  assert.equal(pullIntent(40, 20), false);
  assert.equal(pullIntent(4, 30), true);
  assert.ok(!shouldRefresh(PULL_THRESHOLD - 1));
  assert.ok(shouldRefresh(PULL_THRESHOLD));
  // Passive listeners only (never blocks scrolling), and touch devices only.
  const src = read("src/components/pull-to-refresh.tsx");
  assert.ok(!src.includes("preventDefault"));
  assert.match(src, /\(hover: none\) and \(pointer: coarse\)/);
  assert.match(read("src/app/app/app.css"), /prefers-reduced-motion: reduce\)\s*\{\s*\.ptr\.ptr-busy svg/);
});

test("Trade form + watchlist wiring and FAQ", () => {
  const trade = read("src/components/trade-view.tsx");
  assert.match(trade, /\$ Amount/);
  assert.match(trade, /data-testid="qty-max"/);
  assert.match(trade, /SizeIt/);
  assert.match(trade, /focusParam === "shares"/);
  const watch = read("src/components/watchlist-view.tsx");
  assert.match(watch, /side=buy&focus=shares/);
  assert.match(watch, /side=sell&focus=shares/);
  const ids = allFaqEntries().map((e) => e.id);
  for (const id of ["dollar-buys", "max-button", "watchlist-trading"]) assert.ok(ids.includes(id), id);
});
