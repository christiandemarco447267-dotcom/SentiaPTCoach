// Order basket on every device + saved baskets (Dec 28, 2026 evening): the saved record, saved-basket
// rules, newest-wins sync with the account, moving a signed-out basket in at sign-in, FAQ wording.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyBasketExtra,
  BASKET_MAX_LINES,
  basketExtra,
  basketKey,
  deleteNamedBasket,
  emptyBasketDoc,
  loadBasket,
  loadBasketDoc,
  loadNamedBasket,
  moveGuestBasket,
  parseBasketDoc,
  SAVED_BASKETS_MAX,
  saveBasket,
  saveBasketDoc,
  saveNamedBasket,
  type BasketDoc,
  type BasketLine,
} from "./basket";
import { applyExtras, buildExtras, buildPayload } from "./account-sync";
import { allFaqEntries } from "./faq";
import { createInitialState } from "./storage";

let n = 0;
const line = (p: Partial<BasketLine> = {}): BasketLine => ({ id: `l${++n}`, symbol: "GOOGL", side: "buy", kind: "market", shares: 5, addedAt: "2026-12-28T23:00:00.000Z", ...p });
const doc = (p: Partial<BasketDoc> = {}): BasketDoc => ({ ...emptyBasketDoc(), ...p });
const memory = () => {
  const mem = new Map<string, string>();
  return { mem, storage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } };
};

test("saved record: v2 object round-trips; the first version's array still loads; an account keeps an empty record, a guest doesn't", () => {
  const { mem, storage } = memory();
  const d = doc({ updatedAt: 10, lines: [line({ mood: "calm" })], saved: [{ id: "s1", name: "Tech", savedAt: "x", lines: [line({ symbol: "AAPL" })] }] });
  saveBasketDoc(storage, "cloud:u1", d);
  assert.deepEqual(loadBasketDoc(storage, "cloud:u1"), d);
  saveBasketDoc(storage, "cloud:u1", doc({ updatedAt: 11 }));
  assert.ok(mem.has(basketKey("cloud:u1")), "an account's empty basket is kept (its time stamp clears other devices)");
  saveBasketDoc(storage, "guest", doc({ updatedAt: 11 }));
  assert.equal(mem.has(basketKey("guest")), false);
  mem.set(basketKey("guest"), JSON.stringify([line({ symbol: "MSFT" })]));
  assert.deepEqual(loadBasket(storage, "guest").map((l) => l.symbol), ["MSFT"]);
  assert.equal(loadBasketDoc(storage, "guest").updatedAt, 0);
  // saveBasket keeps the saved baskets and stamps the change.
  saveBasketDoc(storage, "guest", d);
  saveBasket(storage, "guest", [line({ symbol: "NVDA" })], 99);
  const after = loadBasketDoc(storage, "guest");
  assert.equal(after.updatedAt, 99);
  assert.equal(after.saved.length, 1);
  assert.deepEqual(parseBasketDoc("{oops"), emptyBasketDoc());
  assert.equal(parseBasketDoc(JSON.stringify(doc({ lines: [line({ mood: "furious" as never })] }))).lines[0]?.mood, undefined, "unknown moods are dropped");
});

test("Save basket: needs a name and trades; same name replaces; up to 5; market lines forget their price and mood", () => {
  const lines = [line({ price: 201.5, mood: "excited", plan: { why: "w", exit: "e", risk: 50 } }), line({ symbol: "MSFT", kind: "limit", price: 390, side: "sell" })];
  assert.throws(() => saveNamedBasket(doc({ lines }), "   "), /name/);
  assert.throws(() => saveNamedBasket(doc(), "Tech"), /Add some trades/);
  let d = saveNamedBasket(doc({ lines }), "  Weekly   tech ", 1000);
  assert.equal(d.saved.length, 1);
  assert.equal(d.saved[0]?.name, "Weekly tech");
  assert.equal(d.updatedAt, 1000);
  const [m, l] = d.saved[0]!.lines;
  assert.equal(m?.price, undefined, "a market line uses the live price when loaded");
  assert.equal(m?.mood, undefined);
  assert.deepEqual(m?.plan, { why: "w", exit: "e", risk: 50 });
  assert.equal(l?.price, 390, "a limit keeps its price");
  const id = d.saved[0]!.id;
  d = saveNamedBasket({ ...d, lines: [line({ symbol: "AMD" })] }, "weekly TECH", 2000);
  assert.equal(d.saved.length, 1, "same name (any case) replaces");
  assert.equal(d.saved[0]?.id, id);
  assert.deepEqual(d.saved[0]?.lines.map((x) => x.symbol), ["AMD"]);
  for (let i = 1; i < SAVED_BASKETS_MAX; i++) d = saveNamedBasket(d, `B${i}`);
  assert.equal(d.saved.length, SAVED_BASKETS_MAX);
  assert.throws(() => saveNamedBasket(d, "One more"), /up to 5 saved baskets/);
  assert.equal(saveNamedBasket(d, "b1").saved.length, SAVED_BASKETS_MAX, "replacing still works at the cap");
});

test("Load: replace or add (never past 10), quantities as saved, fresh ids; Delete", () => {
  let d = saveNamedBasket(doc({ lines: [line({ shares: 5 }), line({ symbol: "MSFT", shares: 10 })] }), "Tech", 1);
  const id = d.saved[0]!.id;
  d = { ...d, lines: [line({ symbol: "TSLA" })] };
  const replaced = loadNamedBasket(d, id, "replace", 50);
  assert.deepEqual(replaced.lines.map((l) => `${l.symbol}:${l.shares}`), ["GOOGL:5", "MSFT:10"]);
  assert.equal(replaced.updatedAt, 50);
  const added = loadNamedBasket(d, id, "append", 60);
  assert.deepEqual(added.lines.map((l) => l.symbol), ["TSLA", "GOOGL", "MSFT"]);
  assert.equal(new Set(added.lines.map((l) => l.id)).size, 3);
  assert.ok(!d.saved[0]!.lines.some((l) => added.lines.slice(1).some((a) => a.id === l.id)), "loaded lines get new ids");
  const full = { ...d, lines: Array.from({ length: BASKET_MAX_LINES - 1 }, () => line()) };
  assert.throws(() => loadNamedBasket(full, id, "append"), /holds up to 10/);
  assert.equal(loadNamedBasket(full, id, "replace").lines.length, 2);
  assert.throws(() => loadNamedBasket(d, "nope", "replace"), /isn't here/);
  const gone = deleteNamedBasket(d, id, 70);
  assert.equal(gone.saved.length, 0);
  assert.equal(gone.updatedAt, 70);
  assert.equal(deleteNamedBasket(gone, id, 80), gone);
});

test("sync: the account's basket rides in extras; newest updatedAt wins on the device", () => {
  const { storage } = memory();
  assert.equal(buildExtras("u1", storage).extras?.basket, undefined, "nothing until this device has one");
  saveBasketDoc(storage, "cloud:u1", doc({ updatedAt: 100, lines: [line({ symbol: "GOOGL" })] }));
  const ex = buildExtras("u1", storage);
  assert.deepEqual(ex.extras?.basket?.lines.map((l) => l.symbol), ["GOOGL"]);
  const payload = buildPayload(createInitialState(), "u1", storage);
  assert.equal(payload.extras?.basket?.updatedAt, 100);
  // Older remote copy: kept local.
  assert.equal(applyBasketExtra(storage, "u1", doc({ updatedAt: 50, lines: [] })), false);
  assert.equal(loadBasketDoc(storage, "cloud:u1").lines.length, 1);
  // Newer remote copy (another device placed it): taken, and the change key moves so it isn't re-sent stale.
  applyExtras({ extras: { basket: doc({ updatedAt: 200, lines: [line({ symbol: "MSFT", shares: 10 })] }) } }, "u1", storage);
  assert.deepEqual(loadBasketDoc(storage, "cloud:u1").lines.map((l) => l.symbol), ["MSFT"]);
  assert.notEqual(buildExtras("u1", storage).key, ex.key);
  // A device with no copy yet takes the account's, even an old one.
  assert.equal(applyBasketExtra(storage, "u2", doc({ updatedAt: 1, lines: [line()] })), true);
  assert.equal(basketExtra(storage, "u2").doc?.lines.length, 1);
  // Junk from the network never throws and never replaces a real basket.
  assert.equal(applyBasketExtra(storage, "u1", "junk"), false);
  assert.equal(loadBasketDoc(storage, "cloud:u1").lines.length, 1);
});

test("sign-in: a signed-out basket moves into the account's (after its lines, up to 10); what doesn't fit stays", () => {
  const { storage } = memory();
  saveBasketDoc(storage, "cloud:u1", doc({ updatedAt: 500, lines: Array.from({ length: 8 }, () => line({ symbol: "AAPL" })), saved: [{ id: "a", name: "Tech", savedAt: "x", lines: [line()] }] }));
  saveBasketDoc(storage, "guest", doc({ updatedAt: 10, lines: [line({ symbol: "GOOGL" }), line({ symbol: "MSFT" }), line({ symbol: "TSLA" })], saved: [{ id: "g1", name: "tech", savedAt: "x", lines: [line()] }, { id: "g2", name: "Dividends", savedAt: "x", lines: [line()] }] }));
  const moved = moveGuestBasket(storage, "u1", 400);
  assert.deepEqual(moved, { lines: 2, saved: 1 });
  const acct = loadBasketDoc(storage, "cloud:u1");
  assert.equal(acct.lines.length, 10);
  assert.deepEqual(acct.lines.slice(8).map((l) => l.symbol), ["GOOGL", "MSFT"]);
  assert.deepEqual(acct.saved.map((s) => s.name), ["Tech", "Dividends"]);
  assert.ok(acct.updatedAt > 500, "the moved-in basket is the newest copy, so it reaches the account");
  const left = loadBasketDoc(storage, "guest");
  assert.deepEqual(left.lines.map((l) => l.symbol), ["TSLA"]);
  assert.deepEqual(left.saved.map((s) => s.name), ["tech"], "a name the account already has stays on the device");
  assert.deepEqual(moveGuestBasket(storage, "u1"), { lines: 0, saved: 0 }, "nothing fits: nothing moves");
  const fresh = memory();
  assert.deepEqual(moveGuestBasket(fresh.storage, "u9"), { lines: 0, saved: 0 });
});

test("FAQ: the basket entry says it syncs when signed in and baskets can be saved", () => {
  const entry = allFaqEntries().find((e) => e.id === "basket");
  assert.ok(entry);
  assert.ok(/signed in/i.test(entry.a) && /every device/i.test(entry.a), entry.a);
  assert.ok(/Save basket/.test(entry.a) && entry.a.includes(`up to ${SAVED_BASKETS_MAX}`), entry.a);
});
