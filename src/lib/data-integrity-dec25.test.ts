// Dec 25, 2026: exact order↔trade link (schema v8), report cards after trade edits, and realistic mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { applyLedgerTx } from "./ledger";
import { placeOrder, runFillEngine } from "./orders";
import { costsHint, costsLine, realisticCosts, realisticPaused, realisticSettingsPatch, slippedPrice } from "./realistic";
import { resetWorkspace } from "./past-runs";
import { buildWeeklyReport, weekKey } from "./report-card";
import { buy, createInitialState, dropLegacyCommission, linkFilledOrders, migrateUnknown, migrateV7, parseStoredState, rememberLeague, sell, serializeState, updateSettings } from "./storage";
import { must } from "./test-must";
import { editFilledTrade, linkedOrder } from "./trade-edit";
import { AppStateSchema, SCHEMA_VERSION, type AppState, type Holding, type Quote, type Transaction, type WeeklyReport } from "./types";

const q = (symbol: string, price: number): Quote => ({ symbol, price, changePercent: 0, previousClose: price, source: "live" });
const valid = (s: AppState) => assert.ok(AppStateSchema.safeParse(s).success, "schema-valid");
function up8(raw: unknown): AppState {
  const out = migrateUnknown(raw);
  assert.ok(out, "readable");
  return out;
}
const fresh = (cash = 10_000) => createInitialState(cash, { starter: false });

/** The same account as a v7 build saved it: no order↔trade links, no realistic-mode settings. */
function asV7(s: AppState): Record<string, unknown> {
  const raw = JSON.parse(serializeState(s)) as Record<string, unknown>;
  raw.orders = (raw.orders as Record<string, unknown>[]).map(({ txId: _t, ...o }) => (void _t, o));
  raw.transactions = (raw.transactions as Record<string, unknown>[]).map(({ orderId: _o, ...t }) => (void _o, t));
  const { realisticMode: _r, commission: _c, slippagePct: _s, ...settings } = raw.settings as Record<string, unknown>;
  void _r;
  void _c;
  void _s;
  return { ...raw, settings, version: 7 };
}

// ---- 3. exact order ↔ trade link -------------------------------------------------------------

test("a filled order and its trade point at each other (order.txId, trade.orderId)", () => {
  let s = placeOrder(fresh(), { symbol: "AAPL", side: "buy", type: "limit", shares: 10, triggerPrice: 105 });
  s = runFillEngine(s, [q("AAPL", 100)]).state;
  const o = must(s.orders[0]);
  const t = must(s.transactions.find((x) => x.type === "buy"));
  assert.equal(o.txId, t.id);
  assert.equal(t.orderId, o.id);
  assert.equal(linkedOrder(s.orders, t)?.id, o.id);
  valid(s);
  assert.deepEqual(parseStoredState(serializeState(s))?.orders, s.orders, "saved and loaded intact");
});

test("editing a trade updates exactly its own order, even when two orders filled identically in one tick", () => {
  let s = fresh();
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 5, triggerPrice: 105 });
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 5, triggerPrice: 104 });
  s = runFillEngine(s, [q("AAPL", 100)]).state;
  const [o1, o2] = [must(s.orders[0]), must(s.orders[1])];
  assert.equal(o1.status, "filled");
  assert.equal(o2.status, "filled");
  // Same symbol, side, shares, price and second: the old best-guess match can't tell them apart.
  const t2 = must(s.transactions.find((t) => t.id === o2.txId));
  const next = editFilledTrade(s, t2.id, { shares: 4, price: 99 }, null);
  const n1 = must(next.orders.find((o) => o.id === o1.id));
  const n2 = must(next.orders.find((o) => o.id === o2.id));
  assert.deepEqual([n2.shares, n2.fillPrice], [4, 99], "the linked order follows the edit");
  assert.deepEqual([n1.shares, n1.fillPrice], [5, 100], "the other order is untouched");
  // A second edit still finds it by its link (values no longer match the order's original fill).
  const again = editFilledTrade(next, t2.id, { shares: 3, price: 101 }, null);
  assert.deepEqual([must(again.orders.find((o) => o.id === o2.id)).shares, must(again.orders.find((o) => o.id === o2.id)).fillPrice], [3, 101]);
  valid(again);
});

test("old (pre-v8) data: the best-guess match is only a fallback, and an edit links what it matched", () => {
  let s = placeOrder(fresh(), { symbol: "MSFT", side: "buy", type: "limit", shares: 2, triggerPrice: 300 });
  s = runFillEngine(s, [q("MSFT", 290)]).state;
  // Strip the links, as an order filled before v8 would be.
  const old: AppState = { ...s, orders: s.orders.map(({ txId: _t, ...o }) => (void _t, o)), transactions: s.transactions.map(({ orderId: _o, ...t }) => (void _o, t)) };
  const t = must(old.transactions.find((x) => x.type === "buy"));
  assert.equal(linkedOrder(old.orders, t)?.id, must(old.orders[0]).id, "unique match found");
  const next = editFilledTrade(old, t.id, { shares: 2, price: 288 }, null);
  const o = must(next.orders[0]);
  assert.deepEqual([o.fillPrice, o.txId], [288, t.id]);
  assert.equal(must(next.transactions.find((x) => x.id === t.id)).orderId, o.id);
  // A trade that already names another order never borrows an unlinked one.
  const other = { ...t, orderId: "99999999-9999-4999-8999-999999999999" } as Transaction;
  assert.equal(linkedOrder(old.orders, other), undefined);
});

test("upgrade v7 → v8: filled orders get linked to their one matching trade; ambiguous ones stay unlinked; money unchanged", () => {
  let s = fresh();
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 5, triggerPrice: 105 });
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 5, triggerPrice: 104 });
  s = placeOrder(s, { symbol: "MSFT", side: "buy", type: "limit", shares: 1, triggerPrice: 300 });
  s = runFillEngine(s, [q("AAPL", 100), q("MSFT", 290)]).state;
  s = placeOrder(s, { symbol: "AAPL", side: "sell", type: "limit", shares: 1, triggerPrice: 500 }); // stays open
  const v7 = asV7(s);
  const up = up8(v7);
  assert.equal(up.version, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 8);
  const msftOrder = must(up.orders.find((o) => o.symbol === "MSFT"));
  const msftTx = must(up.transactions.find((t) => t.symbol === "MSFT"));
  assert.equal(msftOrder.txId, msftTx.id);
  assert.equal(msftTx.orderId, msftOrder.id);
  const aapl = up.orders.filter((o) => o.symbol === "AAPL" && o.status === "filled");
  assert.equal(aapl.length, 2);
  assert.ok(aapl.every((o) => o.txId === undefined), "two identical candidates: no guess");
  assert.equal(must(up.orders.find((o) => o.status === "open")).txId, undefined);
  assert.deepEqual([up.cash, up.holdings], [s.cash, s.holdings]);
  assert.deepEqual(up.settings, { ...s.settings, realisticMode: false, commission: 0, slippagePct: 0.05 });
  // migrateV7 alone, and with nothing to link, returns the lists as they were.
  const none = linkFilledOrders([] as Record<string, unknown>[], [] as Record<string, unknown>[]);
  assert.deepEqual(none, { orders: [], transactions: [] });
  assert.equal((migrateV7({ version: 7 }) as { version: number }).version, 8);
});

test("upgrade every version v1 → v8 still loads (v1 sample, v6 and v7 saves)", () => {
  const at = "2025-12-31T19:00:00.000Z";
  const v1 = {
    version: 1,
    cash: 1000,
    holdings: [{ id: "11111111-1111-4111-8111-111111111111", symbol: "VTI", name: "VTI", shares: 1, avgCost: 100, createdAt: at }],
    goals: [],
    theses: [],
    createdAt: at,
    updatedAt: at,
  };
  const a = up8(v1);
  assert.equal(a.version, 8);
  assert.equal(a.cash, 1000);
  assert.equal(a.settings.realisticMode, false);
  let s = buy(fresh(), { symbol: "AAPL", shares: 2, price: 150 });
  s = runFillEngine(placeOrder(s, { symbol: "AAPL", side: "sell", type: "limit", shares: 1, triggerPrice: 140 }), [q("AAPL", 151)]).state;
  const v6 = { ...asV7(s), version: 6 } as Record<string, unknown>;
  delete v6.startingSize;
  delete v6.pastRuns;
  const b = up8(v6);
  assert.equal(b.version, 8);
  assert.equal(b.startingSize, 10_000);
  assert.equal(must(b.orders[0]).txId, must(b.transactions.find((t) => t.type === "sell")).id);
  valid(b);
});

// ---- 4. report cards after edits --------------------------------------------------------------

function withReport(s: AppState, week: string, patch: Partial<WeeklyReport> = {}): AppState {
  const draft = buildWeeklyReport(s, week);
  const report: WeeklyReport = { ...draft, tip: "Keep your plan.", tipSource: "ai", createdAt: "2026-12-21T12:00:00.000Z", ...patch };
  return { ...s, reports: [report, ...s.reports] };
}

test("editing a trade inside an issued report card's week recomputes that card and marks it updated", () => {
  let s = fresh();
  s = buy(s, { symbol: "AAPL", shares: 10, price: 100 });
  s = sell(s, { symbol: "AAPL", shares: 10, price: 120 });
  const week = weekKey(Date.parse(must(s.transactions.at(-1)).createdAt));
  s = withReport(s, week);
  s = withReport(s, "2026-01-05"); // another week: never touched
  const before = must(s.reports.find((r) => r.week === week));
  assert.equal(before.best?.gain, 200);
  const sellTx = must(s.transactions.find((t) => t.type === "sell"));
  const next = editFilledTrade(s, sellTx.id, { shares: 10, price: 110 }, null);
  const after = must(next.reports.find((r) => r.week === week));
  assert.equal(after.best?.gain, 100, "best trade uses the corrected sale");
  assert.equal(after.updatedReason, "trade-edit");
  assert.ok(after.updatedAt);
  assert.equal(after.tip, "Keep your plan.", "the coach tip stays");
  assert.equal(after.tipSource, "ai");
  assert.equal(after.createdAt, before.createdAt, "first issued date stays");
  assert.deepEqual(next.reports.find((r) => r.week === "2026-01-05"), s.reports.find((r) => r.week === "2026-01-05"));
  valid(next);
  const buyTx = must(next.transactions.find((t) => t.type === "buy"));
  const noReport = editFilledTrade({ ...next, reports: [] }, buyTx.id, { shares: 10, price: 100.5 }, null);
  assert.deepEqual(noReport.reports, [], "no card for that week: nothing created");
});

test("report card view shows the 'Updated after trade edit' note; the history list says so too", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(path.join(__dirname, "../components/report-card-view.tsx"), "utf8");
  assert.match(src, /Updated after trade edit/);
  assert.match(src, /updated after trade edit/);
});

// ---- 7. realistic mode ----------------------------------------------------------------------------

const realistic = (s: AppState, on = true, commission = 1, slippagePct = 0.05) => updateSettings(s, realisticSettingsPatch(s, { realisticMode: on, commission, slippagePct }));

test("realistic mode turned off: no costs, trades exactly as before", () => {
  const s = realistic(fresh(), false);
  assert.equal(s.settings.realisticMode, false);
  assert.equal(realisticCosts(s, "market"), null);
  const b = buy(s, { symbol: "AAPL", shares: 10, price: 100 }, "", { costs: realisticCosts(s, "market") });
  assert.equal(b.cash, 9_000);
  assert.equal(must(b.transactions.at(-1)).fee, undefined);
});

test("new accounts start with realistic mode ON: $0 commission, 0.05% market slippage (first visit, demo, Reset workspace)", () => {
  for (const s of [createInitialState(), createInitialState(25_000), fresh(), resetWorkspace(realistic(fresh(), false, 3, 0.2))]) {
    assert.deepEqual([s.settings.realisticMode, s.settings.commission, s.settings.slippagePct], [true, 0, 0.05]);
    assert.deepEqual(realisticCosts(s, "market"), { fee: 0, slippagePct: 0.05 });
    assert.equal(realisticCosts(s, "order"), null, "limit/stop orders cost nothing with $0 commission");
  }
  // A new account's first market buy: worse fill, no commission.
  const s = fresh();
  const b = buy(s, { symbol: "AAPL", shares: 10, price: 100 }, "", { costs: realisticCosts(s, "market") });
  const tx = must(b.transactions.at(-1));
  assert.deepEqual([tx.price, tx.fee, tx.slippagePct], [100.05, undefined, 0.05]);
  assert.equal(b.cash, 10_000 - 1000.5);
  // A saved new account reloads exactly as saved (on), not with the legacy defaults.
  const back = must(parseStoredState(serializeState(s)) ?? undefined);
  assert.deepEqual([back.settings.realisticMode, back.settings.commission], [true, 0]);
  // Still paused while in a league.
  assert.equal(realisticCosts(rememberLeague(fresh(), "K7Q2MX"), "market"), null);
});

test("saved accounts are not switched on: v7 → v8 migration and saved v8 'off' stay off", () => {
  const v7 = asV7(fresh());
  const up = must(migrateUnknown(v7) ?? undefined);
  assert.deepEqual([up.settings.realisticMode, up.settings.commission, up.settings.slippagePct], [false, 0, 0.05]);
  assert.equal(realisticCosts(up, "market"), null);
  const off = realistic(fresh(), false, 1, 0.05);
  const again = must(parseStoredState(serializeState(off)) ?? undefined);
  assert.equal(again.settings.realisticMode, false);
  assert.equal(realisticCosts(again, "market"), null);
});

test("upgraded accounts get $0 commission: turning realistic mode on costs only the 0.05% slippage", () => {
  // v7 → v8: off, $0. Turning it on: a market buy pays slippage, no commission.
  const up = must(migrateUnknown(asV7(fresh())) ?? undefined);
  const on = updateSettings(up, realisticSettingsPatch(up, { realisticMode: true }));
  assert.deepEqual([on.settings.realisticMode, on.settings.commission, on.settings.slippagePct], [true, 0, 0.05]);
  assert.deepEqual(realisticCosts(on, "market"), { fee: 0, slippagePct: 0.05 });
  // A saved v8 account still OFF with the old $1 default loads with $0.
  const legacy = must(parseStoredState(serializeState(realistic(fresh(), false, 1, 0.05))) ?? undefined);
  assert.deepEqual([legacy.settings.realisticMode, legacy.settings.commission], [false, 0]);
  assert.equal(dropLegacyCommission(realistic(fresh(), false, 1, 0.05)).settings.commission, 0);
  // Left alone: ON with a fee in use, and OFF with any other amount.
  const onWithFee = must(parseStoredState(serializeState(realistic(fresh(), true, 1, 0.05))) ?? undefined);
  assert.deepEqual([onWithFee.settings.realisticMode, onWithFee.settings.commission], [true, 1]);
  const offTwo = must(parseStoredState(serializeState(realistic(fresh(), false, 2, 0.1))) ?? undefined);
  assert.deepEqual([offTwo.settings.commission, offTwo.settings.slippagePct], [2, 0.1]);
});

test("$0 commission is never shown: only the slippage", () => {
  assert.equal(costsLine({ fee: 0, slippagePct: 0.05 }), "0.05% slippage");
  assert.equal(costsLine({ slippagePct: 0.05 }), "0.05% slippage");
  assert.doesNotMatch(costsHint({ fee: 0, slippagePct: 0.05 }, "market"), /commission|\$0/);
  assert.equal(costsHint({ fee: 0, slippagePct: 0.05 }, "market"), "Realistic mode: market orders fill 0.05% worse than the quote. Change it in Settings.");
  assert.equal(costsHint({ fee: 1, slippagePct: 0.05 }, "market"), "Realistic mode: $1.00 commission, 0.05% slippage per trade. Change it in Settings.");
  assert.equal(costsHint({ fee: 2, slippagePct: 0 }, "order"), "Realistic mode: $2.00 commission when the order fills.");
  assert.equal(costsHint(null, "market"), "");
});

test("realistic mode: a market buy pays slippage and commission; a sale gets less; realized P/L includes both", () => {
  let s = realistic(fresh());
  const c = must(realisticCosts(s, "market"));
  assert.deepEqual(c, { fee: 1, slippagePct: 0.05 });
  assert.equal(slippedPrice(100, "buy", 0.05), 100.05);
  assert.equal(slippedPrice(100, "sell", 0.05), 99.95);
  s = buy(s, { symbol: "AAPL", shares: 10, price: 100 }, "", { costs: c });
  const b = must(s.transactions.at(-1));
  assert.deepEqual([b.price, b.amount, b.fee, b.slippagePct], [100.05, 1000.5, 1, 0.05]);
  assert.equal(s.cash, 10_000 - 1000.5 - 1);
  const h = must(s.holdings.find((x) => x.symbol === "AAPL"));
  assert.equal(h.costBasis, 1001.5, "commission is part of the cost basis");
  s = sell(s, { symbol: "AAPL", shares: 10, price: 110 }, "", { costs: c });
  const sl = must(s.transactions.at(-1));
  assert.deepEqual([sl.price, sl.fee], [109.95, 1]);
  assert.equal(sl.realizedGain, Math.round((1099.5 - 1 - 1001.5) * 100) / 100);
  assert.equal(s.cash, Math.round((10_000 - 1001.5 + 1098.5) * 100) / 100);
  assert.equal(costsLine(sl), "$1.00 commission, 0.05% slippage");
  valid(s);
  // The shared ledger rules (Worker merge / trade edits) replay the same numbers from the saved entries.
  let cash = 0;
  let holdings: Holding[] = [];
  for (const tx of s.transactions) {
    const r = applyLedgerTx<Holding>(cash, holdings, tx as unknown as Record<string, unknown>, (symbol) => ({ id: "22222222-2222-4222-8222-222222222222", name: symbol, createdAt: tx.createdAt, updatedAt: tx.createdAt }));
    assert.ok(r.ok);
    cash = r.cash;
    holdings = r.holdings;
  }
  assert.equal(Math.round(cash * 100) / 100, s.cash);
});

test("realistic mode: limit/stop fills pay only the commission (no slippage)", () => {
  let s = realistic(fresh(), true, 2.5, 0.5);
  s = placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 10, triggerPrice: 105 });
  s = runFillEngine(s, [q("AAPL", 100)]).state;
  const t = must(s.transactions.find((x) => x.type === "buy"));
  assert.deepEqual([t.price, t.fee, t.slippagePct], [100, 2.5, undefined]);
  assert.equal(s.cash, 10_000 - 1000 - 2.5);
  assert.equal(must(s.orders[0]).fillPrice, 100);
});

test("realistic mode applies to new trades only, and edits keep a trade's commission", () => {
  let s = buy(fresh(), { symbol: "AAPL", shares: 10, price: 100 });
  s = realistic(s);
  assert.equal(must(s.transactions.at(-1)).fee, undefined, "earlier trade unchanged");
  s = buy(s, { symbol: "MSFT", shares: 1, price: 200 }, "", { costs: realisticCosts(s, "market") });
  const m = must(s.transactions.at(-1));
  const next = editFilledTrade(s, m.id, { shares: 2, price: 200 }, null);
  const e = must(next.transactions.find((t) => t.id === m.id));
  assert.equal(e.fee, 1);
  assert.equal(next.cash, Math.round((s.cash - (2 * 200 + 1 - (200.1 + 1))) * 100) / 100, "replay: 2 × $200 + $1 commission instead of $200.10 + $1");
});

test("realistic mode can't be changed while in a friend league, and is paused there (league scoring has no costs)", () => {
  let s = realistic(fresh());
  s = rememberLeague(s, "K7Q2MX");
  assert.equal(realisticPaused(s), true);
  assert.equal(realisticCosts(s, "market"), null);
  assert.equal(realisticCosts(s, "order"), null);
  assert.throws(() => realisticSettingsPatch(s, { realisticMode: false }), /friend league/);
  assert.throws(() => realisticSettingsPatch(rememberLeague(fresh(), "K7Q2MX"), { realisticMode: true }), /friend league/);
  // Amounts are clamped to the shared limits.
  const p = realisticSettingsPatch(fresh(), { commission: 50, slippagePct: 7 });
  assert.deepEqual(p, { commission: 10, slippagePct: 1 });
  assert.equal(realisticCosts(realistic(fresh(), true, 0, 0), "market"), null, "zero costs = nothing applied");
});

test("UI wiring: Settings has the realistic-mode panel; the trade form and activity show the costs", async () => {
  const { readFileSync } = await import("node:fs");
  const settings = readFileSync(path.join(__dirname, "../components/settings-view.tsx"), "utf8");
  assert.match(settings, /<RealisticSettings \/>/);
  const panel = readFileSync(path.join(__dirname, "../components/realistic-settings.tsx"), "utf8");
  assert.match(panel, /disabled=\{locked\}/);
  const trade = readFileSync(path.join(__dirname, "../components/trade-view.tsx"), "utf8");
  assert.match(trade, /realistic mode: \$\{costsLine\(c\)\}/);
  assert.match(trade, /Includes \{costsLine\(tx\)\}/);
  const store = readFileSync(path.join(__dirname, "store.tsx"), "utf8");
  assert.match(store, /costs: realisticCosts\(s, "market"\)/);
  assert.match(store, /"snapshots", "dips", "reports"\]/);
});
