// Dec 29, 2026: Add to basket clears the quantity, which removes the estimate, bias nudges and the
// Discipline preview above the buttons (~100 px), so the Trade page jumped. The page now keeps the
// Add to basket button where it was on screen (e2e: work/qa-tools/e2e-basket-checkout-dec29.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";

test("Trade page: Add to basket keeps its button in place (measure before, scroll by the difference after render)", () => {
  const src = readFileSync(path.join(process.cwd(), "src/components/trade-view.tsx"), "utf8");
  assert.match(src, /const keepAddButtonAt = useRef<number \| null>\(null\);/);
  assert.match(src, /useLayoutEffect\(\(\) => \{\s*const before = keepAddButtonAt\.current;/);
  assert.match(src, /window\.scrollBy\(0, delta\)/);
  const push = src.slice(src.indexOf("const pushToBasket"), src.indexOf("const addToBasket"));
  assert.match(push, /keepAddButtonAt\.current = addBtn \? addBtn\.getBoundingClientRect\(\)\.top : null;/);
  // The hook sits above the early "loading" return so hook order never changes.
  assert.ok(src.indexOf("const keepAddButtonAt") < src.indexOf('if (!ready || !state) return <Loading header={false} variant="trade" />;'));
});
