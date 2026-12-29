// Dec 25, 2026: editing OPEN limit/stop orders (shares, price, limit ↔ stop) with the same checks as
// placing one; filled / canceled / rejected orders stay read-only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cancelOrder, editOrder, isOrderEditNote, ORDER_EDIT_NOTE_PREFIX, placeOrder, runFillEngine } from "./orders";
import { TradeError } from "./portfolio";
import { createInitialState } from "./storage";
import { must } from "./test-must";
import { recordsOf } from "./trade-log";
import { AppStateSchema, type AppState, type Quote } from "./types";
import { LIMITS } from "./validation";

const q = (symbol: string, price: number): Quote => ({ symbol, price, changePercent: 0, previousClose: price, source: "live" });

function withBuyLimit(): { s: AppState; id: string } {
  const s = placeOrder(createInitialState(10_000, { starter: false }), { symbol: "AAPL", side: "buy", type: "limit", shares: 10, triggerPrice: 180 });
  return { s, id: must(s.orders.at(-1)).id };
}

test("edit an open order: shares, price and type change; it keeps its place in line and logs a note", async () => {
  const { s, id } = withBuyLimit();
  const before = must(s.orders.find((o) => o.id === id));
  await new Promise((r) => setTimeout(r, 5));
  const next = editOrder(s, id, { shares: 12, triggerPrice: 175.456, type: "stop" });
  assert.ok(AppStateSchema.safeParse(next).success);
  const after = must(next.orders.find((o) => o.id === id));
  assert.deepEqual([after.shares, after.triggerPrice, after.type, after.side, after.symbol, after.status], [12, 175.46, "stop", "buy", "AAPL", "open"]);
  assert.equal(after.createdAt, before.createdAt, "fill priority unchanged");
  assert.ok(after.updatedAt > before.updatedAt, "updatedAt moves");
  assert.equal(after.editedAt, after.updatedAt);
  // Informational activity note; moves no money.
  const note = must(next.transactions.at(-1));
  assert.equal(note.type, "order");
  assert.equal(note.amount, 0);
  assert.equal(next.cash, s.cash);
  assert.ok(note.note.startsWith(ORDER_EDIT_NOTE_PREFIX));
  assert.match(note.note, /Buy limit 10 AAPL @ \$180\.00 → Buy stop 12 AAPL @ \$175\.46/);
  assert.equal(isOrderEditNote(note), true);
  assert.equal(isOrderEditNote({ type: "order", note: "Sell limit 2 AAPL @ $250.00 rejected: x" }), false);
  // Nothing changed → same state, no note.
  assert.equal(editOrder(next, id, { shares: 12, triggerPrice: 175.46, type: "stop" }), next);
  // The edited version is what the account's trade log receives (newest version wins on the server).
  const rec = recordsOf(next).find((r) => r.k === "order" && r.d.id === id);
  assert.equal(must(rec).d.editedAt, after.editedAt);
  assert.equal(must(rec).d.triggerPrice, 175.46);
});

test("edit uses the same checks as placing: cash for buys, shares held for sells, the shared limits", () => {
  const { s, id } = withBuyLimit();
  // $10,000 cash: 100 × $180 = $18,000 is too much — the same message placing gives.
  let placeError = "";
  try {
    placeOrder(s, { symbol: "AAPL", side: "buy", type: "limit", shares: 100, triggerPrice: 180 });
  } catch (e) {
    placeError = (e as Error).message;
  }
  assert.throws(() => editOrder(s, id, { shares: 100, triggerPrice: 180, type: "limit" }), (e: unknown) => e instanceof TradeError && e.message === placeError);
  assert.throws(() => editOrder(s, id, { shares: 0, triggerPrice: 180, type: "limit" }), /positive number of shares/);
  assert.throws(() => editOrder(s, id, { shares: Number.NaN, triggerPrice: 180, type: "limit" }), /positive number of shares/);
  assert.throws(() => editOrder(s, id, { shares: LIMITS.maxShares + 1, triggerPrice: 0.01, type: "limit" }), /positive number of shares/);
  assert.throws(() => editOrder(s, id, { shares: 1, triggerPrice: 0, type: "stop" }), /valid stop price/);
  assert.throws(() => editOrder(s, id, { shares: 1, triggerPrice: LIMITS.maxPrice + 1, type: "limit" }), /valid limit price/);
  assert.throws(() => editOrder(s, id, { shares: 1, triggerPrice: 10, type: "market" as never }), /Limit or Stop/);
  // Sells: can't ask for more shares than held.
  const held = createInitialState(); // 27 VTI (20% of $50,000 at $362.76, rounded down)
  const sellOrder = placeOrder(held, { symbol: "VTI", side: "sell", type: "stop", shares: 10, triggerPrice: 330 });
  const sid = must(sellOrder.orders.at(-1)).id;
  assert.throws(() => editOrder(sellOrder, sid, { shares: 28, triggerPrice: 330, type: "stop" }), /You only hold 27 VTI/);
  const ok = editOrder(sellOrder, sid, { shares: 27, triggerPrice: 380, type: "limit" });
  assert.equal(must(ok.orders.find((o) => o.id === sid)).type, "limit");
  // A rejected edit changes nothing.
  assert.equal(s.orders.length, 1);
});

test("filled, canceled and rejected orders can't be edited; an unknown order neither", () => {
  const { s, id } = withBuyLimit();
  const canceled = cancelOrder(s, id);
  assert.throws(() => editOrder(canceled, id, { shares: 1, triggerPrice: 100, type: "limit" }), /already canceled and can't be edited/);
  const filled = runFillEngine(s, [q("AAPL", 179)]).state;
  assert.equal(must(filled.orders.find((o) => o.id === id)).status, "filled");
  assert.throws(() => editOrder(filled, id, { shares: 1, triggerPrice: 100, type: "limit" }), /already filled/);
  const rejected = { ...s, orders: s.orders.map((o) => ({ ...o, status: "rejected" as const, reason: "x" })) };
  assert.throws(() => editOrder(rejected, id, { shares: 1, triggerPrice: 100, type: "limit" }), /already rejected/);
  assert.throws(() => editOrder(s, "00000000-0000-4000-8000-000000000000", { shares: 1, triggerPrice: 100, type: "limit" }), /no longer exists/);
});

test("an edited order fills on its new terms (limit → stop flips the trigger direction)", () => {
  const { s, id } = withBuyLimit();
  // Buy limit @180 would fill at 179; as a buy stop @190 it waits for a rise.
  const stop = editOrder(s, id, { shares: 5, triggerPrice: 190, type: "stop" });
  assert.equal(runFillEngine(stop, [q("AAPL", 179)]).events.length, 0);
  const { state, events } = runFillEngine(stop, [q("AAPL", 191)]);
  assert.equal(must(events[0]).kind, "filled");
  assert.equal(must(state.holdings.find((h) => h.symbol === "AAPL")).shares, 5);
  assert.throws(() => editOrder(state, id, { shares: 6, triggerPrice: 190, type: "stop" }), /already filled/);
});

test("trade screen: Edit only on open orders, in an accessible dialog", () => {
  const read = (...p: string[]) => readFileSync(join(process.cwd(), "src", ...p), "utf8");
  const view = read("components", "trade-view.tsx");
  // Open orders get onEdit; the history list renders rows without it, and the row shows Edit only while open.
  assert.match(view, /openOrders\.map\(\(order\) => \(\s*<OrderRow[\s\S]*?onEdit=/);
  assert.match(view, /closedOrders\.map\(\(order\) => \(\s*<OrderRow key=\{order\.id\} order=\{order\} \/>/);
  assert.match(view, /order\.status === "open" && \(onEdit \|\| onCancel\)/);
  assert.match(view, /state\.orders\.find\(\(o\) => o\.id === editId && o\.status === "open"\)/);
  const dialog = read("components", "order-edit-dialog.tsx");
  assert.match(dialog, /<Dialog open=\{order !== null\}[^>]*labelledBy="edit-order-title" describedBy="edit-order-desc"/);
  assert.match(dialog, /inputMode="decimal"/);
  const trap = read("components", "dialog.tsx");
  assert.match(trap, /aria-modal="true"/);
  assert.match(trap, /e\.key !== "Tab"/);
});

test("dialogs render into <body>, so a frosted panel can't clip or position them", () => {
  const src = readFileSync(join(process.cwd(), "src", "components", "dialog.tsx"), "utf8");
  assert.match(src, /import \{ createPortal \} from "react-dom";/);
  assert.match(src, /return createPortal\(\s*<div\s+className="modal-overlay"/);
  assert.match(src, /document\.body,\s*\);/);
});
