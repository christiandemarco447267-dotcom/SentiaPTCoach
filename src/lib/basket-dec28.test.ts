// Order basket (Dec 28, 2026): totals, cash pre-check, placement order, partial failure, saved state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addLine,
  BASKET_MAX_LINES,
  basketKey,
  basketTotals,
  cashPrecheck,
  estimateLine,
  loadBasket,
  parseBasket,
  placeBasket,
  placementOrder,
  remainingAfter,
  saveBasket,
  type BasketLine,
} from "./basket";
import { allFaqEntries } from "./faq";
import { createInitialState, buy, sell } from "./storage";
import { placeOrder } from "./orders";
import { realisticCosts } from "./realistic";

let n = 0;
const line = (p: Partial<BasketLine>): BasketLine => ({ id: `l${++n}`, symbol: "GOOGL", side: "buy", kind: "market", shares: 1, addedAt: "2026-12-28T18:00:00.000Z", ...p });

test("estimate: market lines use the live quote plus slippage and commission; limit/stop lines their price + commission", () => {
  const costs = { fee: 1, slippagePct: 0.05 };
  const b = estimateLine(line({ shares: 5 }), 200, true, costs);
  assert.equal(b.price, 200.1);
  assert.equal(b.amount, 1001.5); // 5 × 200.10 + $1
  const s = estimateLine(line({ side: "sell", shares: 10 }), 400, true, costs);
  assert.equal(s.price, 399.8);
  assert.equal(s.amount, 3997); // 10 × 399.80 − $1
  const lim = estimateLine(line({ kind: "limit", price: 150, shares: 2 }), 200, true, { fee: 1, slippagePct: 0 });
  assert.deepEqual(lim, { price: 150, amount: 301 });
  // Live market with no quote: unpriced (never the typed limit).
  assert.deepEqual(estimateLine(line({ price: 190 }), undefined, true, null), { price: null, amount: null });
  // Simulated feed: the typed price is the fill price.
  assert.equal(estimateLine(line({ price: 190, shares: 2 }), 200, false, null).amount, 380);
});

test("totals: buys, sells, cash after; only market sells fund buys; unpriced lines counted", () => {
  const lines = [line({ shares: 5 }), line({ symbol: "MSFT", shares: 10 }), line({ side: "sell", symbol: "AAPL", shares: 2 }), line({ side: "sell", kind: "limit", symbol: "NVDA", shares: 1, price: 500 }), line({ symbol: "TSLA" })];
  const est = [{ price: 200, amount: 1000 }, { price: 400, amount: 4000 }, { price: 250, amount: 500 }, { price: 500, amount: 500 }, { price: null, amount: null }];
  const t = basketTotals(lines, est, 10_000);
  assert.deepEqual(t, { buys: 5000, sells: 1000, fundingSells: 500, cashAfter: 6000, unpriced: 1 });
});

test("cash pre-check blocks before anything is placed, counting market-sell proceeds", () => {
  const t = { buys: 5000, sells: 600, fundingSells: 600, cashAfter: 0, unpriced: 0 };
  assert.equal(cashPrecheck(t, 4400), null);
  const msg = cashPrecheck(t, 4000);
  assert.ok(msg && /Not enough cash/.test(msg) && /\$400\.00 short/.test(msg) && /Nothing was placed/.test(msg), msg ?? "");
});

test("placement order: sells first, then buys, each in listed order", () => {
  const a = line({ symbol: "A" });
  const b = line({ symbol: "B", side: "sell" });
  const c = line({ symbol: "C" });
  const d = line({ symbol: "D", side: "sell" });
  assert.deepEqual(placementOrder([a, b, c, d]).map((l) => l.symbol), ["B", "D", "A", "C"]);
});

test("partial failure: a failing line doesn't stop the rest and stays in the basket", () => {
  const lines = [line({ symbol: "GOOGL" }), line({ symbol: "HALT" }), line({ symbol: "MSFT", kind: "limit", price: 300 })];
  const placed: string[] = [];
  const results = placeBasket(lines, (l) => {
    if (l.symbol === "HALT") throw new Error("No live price for HALT right now, so a market order can't fill.");
    placed.push(l.symbol);
    return l.kind === "market" ? { status: "filled", detail: "Bought" } : { status: "pending", detail: "Buy limit order placed" };
  });
  assert.deepEqual(placed, ["GOOGL", "MSFT"]);
  assert.deepEqual(results.map((r) => r.status), ["filled", "failed", "pending"]);
  assert.match(results[1]?.detail ?? "", /No live price/);
  assert.deepEqual(remainingAfter(lines, results).map((l) => l.symbol), ["HALT"]);
});

test("real ledger: GOOGL 5 + MSFT 10 through the single-order functions; a buy past cash fails alone", () => {
  let s = createInitialState();
  s = { ...s, cash: 6000, holdings: [], settings: { ...s.settings, realisticMode: false } };
  const lines = [line({ symbol: "GOOGL", shares: 5 }), line({ symbol: "MSFT", shares: 10 }), line({ symbol: "AAPL", shares: 100 }), line({ symbol: "MSFT", kind: "limit", shares: 1, price: 300 })];
  const px: Record<string, number> = { GOOGL: 200, MSFT: 400, AAPL: 250 };
  const results = placeBasket(lines, (l) => {
    if (l.kind !== "market") {
      s = placeOrder(s, { symbol: l.symbol, side: l.side, type: l.kind, shares: l.shares, triggerPrice: l.price ?? 0 });
      return { status: "pending", detail: "placed" };
    }
    const price = px[l.symbol] ?? 0;
    s = l.side === "buy" ? buy(s, { symbol: l.symbol, shares: l.shares, price }, "", { costs: realisticCosts(s, "market") }) : sell(s, { symbol: l.symbol, shares: l.shares, price });
    return { status: "filled", detail: "filled" };
  });
  assert.deepEqual(results.map((r) => r.status), ["filled", "filled", "failed", "pending"]);
  assert.equal(s.cash, 1000); // 6000 − (5 × 200 + 10 × 400); the open limit order holds no cash
  assert.ok(/cash/i.test(results[2]?.detail ?? ""), results[2]?.detail);
});

test("cap of 10 lines", () => {
  let lines: BasketLine[] = [];
  for (let i = 0; i < BASKET_MAX_LINES; i++) lines = addLine(lines, line({}));
  assert.throws(() => addLine(lines, line({})), /up to 10/);
  assert.equal(BASKET_MAX_LINES, 10);
});

test("saved state: per scope, round-trips, drops malformed lines, empty basket removes the key", () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const lines = [line({ symbol: "GOOGL", shares: 5, mood: "calm", plan: { why: "w", exit: "e", risk: 50 } }), line({ symbol: "MSFT", kind: "stop", price: 390, side: "sell" })];
  saveBasket(storage, "guest", lines);
  assert.deepEqual(loadBasket(storage, "guest"), lines);
  assert.deepEqual(loadBasket(storage, "cloud:u1"), []);
  assert.ok(mem.has(basketKey("guest")));
  saveBasket(storage, "guest", []);
  assert.equal(mem.has(basketKey("guest")), false);
  const raw = JSON.stringify([{ symbol: "bad sym!", side: "buy", kind: "market", shares: 1 }, { symbol: "AAPL", side: "buy", kind: "limit", shares: 1 }, { symbol: "aapl", side: "sell", kind: "market", shares: 2, plan: { why: "x", exit: "y", risk: 1 } }, null, 5]);
  const parsed = parseBasket(raw);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.symbol, "AAPL");
  assert.equal(parsed[0]?.plan, undefined, "plans only ride on buys");
  assert.deepEqual(parseBasket("{not json"), []);
});

test("FAQ answers 'Can I place several trades at once?' in the Trading section, matching the cap", () => {
  const entry = allFaqEntries().find((e) => e.id === "basket");
  assert.ok(entry);
  assert.equal(entry.q, "Can I place several trades at once?");
  assert.ok(entry.a.includes(`up to ${BASKET_MAX_LINES} trades`));
  assert.ok(/Sells go first/.test(entry.a) && /nothing is placed/.test(entry.a));
});

test("Trade page wires the basket through the single-order actions and a portaled dialog", () => {
  const view = readFileSync("src/components/trade-view.tsx", "utf8");
  assert.ok(view.includes("Add to basket"));
  assert.ok(/actions\.placeOrder\(\{ symbol: line\.symbol/.test(view) && /actions\.buy\(\{ symbol: line\.symbol/.test(view) && /actions\.sell\(\{ symbol: line\.symbol/.test(view));
  assert.ok(view.includes("toBasket"), "buys still go through the pre-trade checklist");
  const ui = readFileSync("src/components/order-basket.tsx", "utf8");
  assert.ok(ui.includes('from "./dialog"'), "uses the shared Dialog (portals into <body>, holds toasts)");
});
