// Dec 25, 2026: editing FILLED trades — ledger recompute, guards (later cash/shares, day range,
// ±20% band of the original), the friend-league lock, edit history, and sync of edited trades.
import { test } from "node:test";
import assert from "node:assert/strict";
import { benchmarkStats, winRate } from "./benchmark";
import { realizedPnl } from "./portfolio";
import { buy, createInitialState, migrateUnknown, parseStoredState, rememberLeague, sell, serializeState } from "./storage";
import { must } from "./test-must";
import { editFilledTrade, editPriceBounds, originalSummary, tradeEditBlock, tradeMarketDate } from "./trade-edit";
import { recordKey, recordsOf } from "./trade-log";
import { AppStateSchema, type AppState, type PerfSnapshot, type Transaction } from "./types";
import { LIMITS } from "./validation";

const txOf = (s: AppState, pred: (t: Transaction) => boolean) => must(s.transactions.find(pred));

/** $10,000 cash; buy 10 AAPL @100, buy 5 MSFT @200, sell 5 AAPL @120. */
function account(): AppState {
  let s = createInitialState(10_000, { starter: false });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 100 });
  s = buy(s, { symbol: "MSFT", shares: 5, price: 200 });
  s = sell(s, { symbol: "AAPL", shares: 5, price: 120 });
  return s;
}
const aaplBuy = (s: AppState) => txOf(s, (t) => t.type === "buy" && t.symbol === "AAPL");
const aaplSell = (s: AppState) => txOf(s, (t) => t.type === "sell" && t.symbol === "AAPL");

test("editing a buy's price replays the ledger: cash, avg cost, later cashAfter and realized P/L all recompute", () => {
  const s = account();
  assert.equal(s.cash, 8_600);
  assert.equal(aaplSell(s).realizedGain, 100);
  const next = editFilledTrade(s, aaplBuy(s).id, { shares: 10, price: 90 }, null);
  assert.ok(AppStateSchema.safeParse(next).success);
  assert.equal(next.cash, 8_700, "10,000 − 900 − 1,000 + 600");
  const b = aaplBuy(next);
  assert.deepEqual([b.shares, b.price, b.amount, b.cashAfter], [10, 90, 900, 9_100]);
  assert.equal(txOf(next, (t) => t.symbol === "MSFT").cashAfter, 8_100);
  assert.equal(aaplSell(next).realizedGain, 150, "600 − 5 × 90");
  assert.equal(aaplSell(next).cashAfter, 8_700);
  const aapl = must(next.holdings.find((h) => h.symbol === "AAPL"));
  assert.deepEqual([aapl.shares, aapl.avgCost], [5, 90]);
  assert.equal(aapl.id, must(s.holdings.find((h) => h.symbol === "AAPL")).id, "position keeps its id");
  assert.equal(realizedPnl(next), 150);
  // Edit history keeps the original values; the label reads them.
  assert.deepEqual(b.edits?.map((e) => [e.shares, e.price, e.amount]), [[10, 100, 1_000]]);
  assert.equal(originalSummary(b), "Originally 10 @ $100.00");
  // Saved and loaded intact.
  assert.deepEqual(parseStoredState(serializeState(next))?.transactions, next.transactions);
});

test("editing a sell's shares recomputes the position and realized P/L; win rate follows the ledger", () => {
  const s = account();
  const next = editFilledTrade(s, aaplSell(s).id, { shares: 8, price: 97 }, null);
  assert.equal(must(next.holdings.find((h) => h.symbol === "AAPL")).shares, 2);
  assert.equal(aaplSell(next).realizedGain, -24, "8 × 97 − 8 × 100");
  assert.equal(next.cash, 8_000 + 776);
  assert.equal(winRate(next.transactions).wins, 0);
  assert.equal(winRate(s.transactions).wins, 1);
  // Selling every share closes the position.
  const closed = editFilledTrade(s, aaplSell(s).id, { shares: 10, price: 120 }, null);
  assert.equal(closed.holdings.some((h) => h.symbol === "AAPL"), false);
});

test("an edit that leaves a later entry without cash or shares is refused, naming it; nothing changes", () => {
  let s = createInitialState(2_000, { starter: false });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 100 });
  s = buy(s, { symbol: "MSFT", shares: 5, price: 200 });
  assert.equal(s.cash, 0);
  assert.throws(() => editFilledTrade(s, aaplBuy(s).id, { shares: 10, price: 110 }, null), /your buy of 5 MSFT on .* wouldn't work any more, because there wouldn't be enough cash for it/);
  const t = account();
  assert.throws(() => editFilledTrade(t, aaplBuy(t).id, { shares: 4, price: 100 }, null), /your sale of 5 AAPL .* you wouldn't hold enough shares/);
  assert.equal(aaplBuy(t).shares, 10, "the account is unchanged");
  assert.throws(() => editFilledTrade(t, aaplBuy(t).id, { shares: 0, price: 100 }, null), /positive number of shares/);
  assert.throws(() => editFilledTrade(t, aaplBuy(t).id, { shares: 1, price: 0 }, null), /above \$0/);
  // No change → same state.
  assert.equal(editFilledTrade(t, aaplBuy(t).id, { shares: 10, price: 100 }, null), t);
});

test("price guard: within that day's low–high when known, else ±20% of the ORIGINAL price", () => {
  const s = account();
  const id = aaplBuy(s).id;
  // No day data: 80–120.
  assert.deepEqual(editPriceBounds(s, aaplBuy(s), null), { low: 80, high: 120, source: "band" });
  assert.throws(() => editFilledTrade(s, id, { shares: 10, price: 79.99 }, null), /isn't available, so the fill price can move at most 20% from the original \$100\.00: \$80\.00 to \$120\.00/);
  const once = editFilledTrade(s, id, { shares: 10, price: 119 }, null);
  // A second edit can't walk further: the band stays around the original $100.
  assert.throws(() => editFilledTrade(once, id, { shares: 10, price: 142 }, null), /original \$100\.00/);
  // Day range wins when known.
  const range = { low: 95, high: 105 };
  assert.throws(() => editFilledTrade(s, id, { shares: 10, price: 106 }, range), /within that day's range for AAPL: \$95\.00 to \$105\.00/);
  assert.equal(aaplBuy(editFilledTrade(s, id, { shares: 10, price: 104.5 }, range)).price, 104.5);
  // A later 2-for-1 split: the (split-adjusted) quoted range is scaled back to that day's prices.
  const split = { ...s, transactions: [...s.transactions, { id: "33333333-3333-4333-8333-333333333333", type: "split" as const, symbol: "AAPL", shares: 5, ratio: 2, amount: 0, cashAfter: s.cash, note: "2-for-1", createdAt: new Date(Date.now() + 60_000).toISOString() }] };
  assert.deepEqual(editPriceBounds(split, aaplBuy(split), { low: 47.5, high: 52.5 }), { low: 95, high: 105, source: "day-range" });
  assert.match(tradeMarketDate("2026-12-19T03:00:00Z"), /^2026-12-18$/, "a trade at 10 PM New York counts for that New York day");
  assert.equal(LIMITS.tradeEditBand, 0.2);
});

test("league rule: while in a friend league, filled trades can't be edited (standings use this account's returns)", () => {
  const s = rememberLeague(account(), "ABCDEF");
  const reason = tradeEditBlock(s, aaplBuy(s));
  assert.match(must(reason ?? undefined), /can't be edited while you're in a friend league/);
  assert.throws(() => editFilledTrade(s, aaplBuy(s).id, { shares: 10, price: 99 }, null), /friend league/);
  // Leaving the league allows edits again.
  assert.equal(tradeEditBlock({ ...s, leagues: [] }, aaplBuy(s)), null);
});

test("only the current run's own, fully recorded, consistent trades are editable", () => {
  const starter = createInitialState(); // sample buys
  const starterBuy = txOf(starter, (t) => t.type === "buy");
  assert.match(must(tradeEditBlock(starter, starterBuy) ?? undefined), /sample starter/);
  const s = account();
  assert.match(must(tradeEditBlock(s, txOf(s, (t) => t.type === "deposit")) ?? undefined), /Only filled buys and sells/);
  assert.match(must(tradeEditBlock({ ...s, history: { ...s.history, trimmed: 3 } }, aaplBuy(s)) ?? undefined), /rolled into your lifetime totals/);
  // History that doesn't add up to today's balance: refused, nothing changes.
  assert.throws(() => editFilledTrade({ ...s, cash: s.cash + 1 }, aaplBuy(s).id, { shares: 10, price: 99 }, null), /doesn't add up/);
  // At most 10 edits per trade.
  let e = s;
  for (let i = 0; i < LIMITS.maxTxEdits; i += 1) e = editFilledTrade(e, aaplBuy(e).id, { shares: 10, price: 100 + (i % 2 ? 1 : 2) }, null);
  assert.equal(aaplBuy(e).edits?.length, LIMITS.maxTxEdits);
  assert.match(must(tradeEditBlock(e, aaplBuy(e)) ?? undefined), /up to 10 times/);
  assert.ok(AppStateSchema.safeParse(e).success);
});

test("performance points after the trade are re-valued and the time-weighted index re-chained", () => {
  const s = account();
  const after = Date.now() + 60_000;
  const snaps: PerfSnapshot[] = [
    { t: new Date(after).toISOString(), value: 10_000, spy: 500, flow: 0, src: "live", idx: 100 },
    { t: new Date(after + 86_400_000).toISOString(), value: 10_100, spy: 505, flow: 0, src: "live", idx: 101 },
  ];
  const before = { ...s, snapshots: snaps };
  const next = editFilledTrade(before, aaplBuy(before).id, { shares: 10, price: 90 }, null);
  assert.deepEqual(next.snapshots.map((p) => p.value), [10_100, 10_200], "+$100 cash from the cheaper buy");
  assert.equal(must(next.snapshots[0]).idx, 100);
  assert.ok(Math.abs(must(must(next.snapshots[1]).idx) - (100 * 10_200) / 10_100) < 1e-9);
  const stats = benchmarkStats(next.snapshots, next.transactions);
  assert.ok(Number.isFinite(stats.totalReturnPct));
  // Points before the trade are untouched.
  const early = { ...s, snapshots: [{ ...must(snaps[0]), t: "2020-01-01T00:00:00.000Z" }] };
  assert.deepEqual(editFilledTrade(early, aaplBuy(early).id, { shares: 10, price: 90 }, null).snapshots, early.snapshots);
});

test("sync + upgrade: an edited trade is a new log record, and saves without edits still load", () => {
  const s = account();
  const id = aaplBuy(s).id;
  const before = recordsOf(s).map(recordKey);
  const next = editFilledTrade(s, id, { shares: 10, price: 95 }, null);
  const keys = recordsOf(next).map(recordKey);
  assert.ok(before.includes(`tx:${id}`));
  assert.ok(keys.includes(`tx:${id}:e1`), "the edited version is queued for the account's log");
  // A v6 save (no edits field anywhere) loads; a v7 save keeps the edit history.
  const v6: Record<string, unknown> = { ...(JSON.parse(serializeState(s)) as Record<string, unknown>), version: 6 };
  delete v6.startingSize;
  delete v6.pastRuns;
  assert.ok(migrateUnknown(v6));
  assert.deepEqual(must(migrateUnknown(JSON.parse(serializeState(next)))?.transactions.find((t) => t.id === id)).edits, aaplBuy(next).edits);
});

test("trade screen: Edit on editable filled trades, an 'Edited' label that reveals the original, and the league reason", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const view = readFileSync(join(process.cwd(), "src", "components", "trade-view.tsx"), "utf8");
  assert.match(view, /!tradeEditBlock\(state, tx\) \? \(/);
  assert.match(view, /className="pill pill-compact trade-edited"\s*aria-expanded=\{shownOriginal === tx\.id\}/);
  assert.match(view, /shownOriginal === tx\.id \? <span className="muted">\{originalSummary\(tx\)\}<\/span>/);
  assert.match(view, /can&apos;t be edited while you&apos;re in a friend league/);
  const dialog = readFileSync(join(process.cwd(), "src", "components", "trade-edit-dialog.tsx"), "utf8");
  assert.match(dialog, /The date can&apos;t be changed/);
  assert.match(dialog, /isn't available, so the fill price can move at most/);
  assert.match(dialog, /labelledBy="edit-trade-title"/);
});

test("editing a trade that a limit/stop order filled updates that order's recorded shares and fill price", async () => {
  const { placeOrder, runFillEngine } = await import("./orders");
  let s = createInitialState(10_000, { starter: false });
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 10, triggerPrice: 105 });
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 2, triggerPrice: 50 });
  s = runFillEngine(s, [{ symbol: "AAPL", price: 100, changePercent: 0, previousClose: 100, source: "live" }]).state;
  const filled = must(s.orders.find((o) => o.status === "filled"));
  assert.deepEqual([filled.shares, filled.fillPrice], [10, 100]);
  const t = aaplBuy(s);
  let next = editFilledTrade(s, t.id, { shares: 8, price: 98 }, null);
  const o = must(next.orders.find((x) => x.id === filled.id));
  assert.deepEqual([o.shares, o.fillPrice], [8, 98]);
  const open = must(next.orders.find((x) => x.status === "open"));
  assert.deepEqual([open.shares, open.triggerPrice], [2, 50], "the open order is untouched");
  // A second edit still finds it (matched on the current values, not the original ones).
  next = editFilledTrade(next, t.id, { shares: 9, price: 101 }, null);
  const o2 = must(next.orders.find((x) => x.id === filled.id));
  assert.deepEqual([o2.shares, o2.fillPrice], [9, 101]);
  assert.ok(AppStateSchema.safeParse(next).success);
  // A market trade has no order: orders are left exactly as they were.
  const m = buy(next, { symbol: "MSFT", shares: 1, price: 200 });
  const after = editFilledTrade(m, txOf(m, (x) => x.symbol === "MSFT").id, { shares: 1, price: 190 }, null);
  assert.deepEqual(after.orders, m.orders);
});
