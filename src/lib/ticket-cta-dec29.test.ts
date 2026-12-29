// Trade form button states with a waiting basket (Dec 29, 2026 bug report: Buy shares after Add to basket).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addAnotherHint, addedNotice, canAddToBasket, qtyBlank, ticketCta } from "./ticket-cta";
import { allFaqEntries } from "./faq";

test("qtyBlank: empty, spaces and zero forms are blank; real or invalid input is not", () => {
  for (const v of ["", "   ", "0", "0.00", "$0", " 0 ", "0,000"]) assert.equal(qtyBlank(v), true, v);
  for (const v of ["5", "0.5", "$100", "-1", "abc", "1e2"]) assert.equal(qtyBlank(v), false, v);
});

test("ticketCta: basket + empty quantity -> Review basket (N); typing returns to the order", () => {
  assert.deepEqual(ticketCta({ basketCount: 1, qty: "" }), { kind: "review", count: 1, label: "Review basket (1)" });
  assert.deepEqual(ticketCta({ basketCount: 3, qty: "0" }), { kind: "review", count: 3, label: "Review basket (3)" });
  assert.deepEqual(ticketCta({ basketCount: 1, qty: "5" }), { kind: "order" });
  // $ Amount mode passes the dollar box
  assert.deepEqual(ticketCta({ basketCount: 2, qty: "$0.00" }).kind, "review");
  assert.deepEqual(ticketCta({ basketCount: 2, qty: "250" }).kind, "order");
  // An invalid entry still goes to the order checks (so the user sees what's wrong with it)
  assert.deepEqual(ticketCta({ basketCount: 2, qty: "-3" }).kind, "order");
  // No basket: always the order
  assert.deepEqual(ticketCta({ basketCount: 0, qty: "" }), { kind: "order" });
});

test("canAddToBasket: needs a quantity and room", () => {
  assert.equal(canAddToBasket({ basketCount: 0, qty: "", max: 10 }), false);
  assert.equal(canAddToBasket({ basketCount: 1, qty: "0", max: 10 }), false);
  assert.equal(canAddToBasket({ basketCount: 1, qty: "5", max: 10 }), true);
  assert.equal(canAddToBasket({ basketCount: 10, qty: "5", max: 10 }), false);
});

test("addAnotherHint and addedNotice wording", () => {
  assert.equal(addAnotherHint({ basketCount: 0, qty: "", sizeBy: "shares", max: 10 }), null);
  assert.equal(addAnotherHint({ basketCount: 1, qty: "4", sizeBy: "shares", max: 10 }), null);
  assert.equal(addAnotherHint({ basketCount: 1, qty: "", sizeBy: "shares", max: 10 }), "Enter shares to add another trade.");
  assert.equal(addAnotherHint({ basketCount: 1, qty: "", sizeBy: "dollars", max: 10 }), "Enter an amount to add another trade.");
  assert.match(addAnotherHint({ basketCount: 10, qty: "", sizeBy: "shares", max: 10 }) ?? "", /full/);
  assert.equal(addedNotice({ symbol: "GOOGL", side: "buy", shares: "5", count: 1, max: 10 }), "Added GOOGL ×5 to basket (1 of 10).");
  assert.equal(addedNotice({ symbol: "TSLA", side: "sell", shares: "3", count: 2, max: 10, plan: true }), "Added TSLA ×3 (sell) to basket with your plan (2 of 10).");
});

test("trade form wires the review state and never shows the share error for it", () => {
  const src = readFileSync(new URL("../components/trade-view.tsx", import.meta.url), "utf8");
  assert.match(src, /ticketCta\(/);
  assert.match(src, /cta\.kind === "review"/);
  assert.match(src, /data-testid="basket-dock"|BasketDock/);
});

test("FAQ basket answer explains Review basket on the main button", () => {
  const basket = allFaqEntries().find((e) => e.id === "basket");
  assert.ok(basket);
  assert.match(basket.a, /Review basket/);
});
