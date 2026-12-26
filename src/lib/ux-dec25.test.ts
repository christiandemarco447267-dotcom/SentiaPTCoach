// Dec 25, 2026 UX upgrades: edit any trade from the full activity list (paging), darker dialogs,
// and the "Run N · $10K" tag on the profile and share cards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACTIVITY_FIRST_PAGE, ACTIVITY_PAGE_STEP, activityPage, shownToInclude } from "./activity-page";
import { changeAccountSize } from "./past-runs";
import { compactMoney, runTag } from "./run-tag";
import { tradeCardData } from "./share-card";
import { buy, createInitialState, rememberLeague, sell } from "./storage";
import { must } from "./test-must";
import { editFilledTrade, tradeEditBlock } from "./trade-edit";
import type { AppState } from "./types";

/** $100K, no starter; 30 buys of 1 AAPL @100 (oldest first) and one sell. */
function longLedger(): AppState {
  let s = createInitialState(100_000, { starter: false });
  for (let i = 0; i < 30; i++) s = buy(s, { symbol: "AAPL", shares: 1, price: 100 });
  return sell(s, { symbol: "AAPL", shares: 5, price: 110 });
}

test("activity paging: first page is the newest 8, Show more adds 25, then the rest; nothing duplicated or lost", () => {
  const s = longLedger();
  const total = s.transactions.length;
  assert.equal(total, 32, "deposit + 30 buys + 1 sell");
  const first = activityPage(s.transactions, ACTIVITY_FIRST_PAGE);
  assert.equal(first.rows.length, 8);
  assert.equal(must(first.rows[0]).type, "sell", "newest first");
  assert.equal(first.remaining, 24);
  assert.equal(first.nextStep, Math.min(ACTIVITY_PAGE_STEP, 24));
  const second = activityPage(s.transactions, ACTIVITY_FIRST_PAGE + first.nextStep);
  assert.equal(second.rows.length, total);
  assert.equal(second.remaining, 0);
  assert.equal(second.nextStep, 0);
  assert.equal(new Set(second.rows.map((t) => t.id)).size, total);
  assert.equal(must(second.rows[total - 1]).type, "deposit", "oldest last");
  // Out-of-range / odd inputs are clamped.
  assert.equal(activityPage(s.transactions, 10_000).rows.length, total);
  assert.equal(activityPage(s.transactions, -3).rows.length, 0);
  assert.equal(activityPage(s.transactions, Number.NaN).rows.length, ACTIVITY_FIRST_PAGE);
  assert.equal(activityPage([], 8).rows.length, 0);
});

test("shownToInclude grows the page just enough to show a given trade", () => {
  const s = longLedger();
  const oldest = must(s.transactions[1]); // first buy
  assert.equal(shownToInclude(s.transactions, oldest.id, 8), 31);
  assert.equal(shownToInclude(s.transactions, must(s.transactions[31]).id, 8), 8);
  assert.equal(shownToInclude(s.transactions, "nope", 8), 8);
});

test("a trade older than the newest 8 is still editable (same rules), and the edit replays the ledger", () => {
  const s = longLedger();
  const oldBuy = must(s.transactions[1]);
  const newestEight = activityPage(s.transactions, ACTIVITY_FIRST_PAGE).rows.map((t) => t.id);
  assert.ok(!newestEight.includes(oldBuy.id), "outside the first page");
  assert.equal(tradeEditBlock(s, oldBuy), null);
  const next = editFilledTrade(s, oldBuy.id, { shares: 1, price: 95 }, null);
  assert.equal(next.cash, s.cash + 5);
  // League lock and starter rules still apply to old trades.
  const inLeague = rememberLeague(s, "ABCD2345");
  assert.match(tradeEditBlock(inLeague, oldBuy) ?? "", /friend league/);
  const starter = createInitialState();
  const starterBuy = must(starter.transactions.find((t) => t.type === "buy"));
  assert.match(tradeEditBlock(starter, starterBuy) ?? "", /starter/);
});

test("compactMoney: $1K, $10K, $1.5M, one decimal at most", () => {
  assert.equal(compactMoney(1_000), "$1K");
  assert.equal(compactMoney(10_000), "$10K");
  assert.equal(compactMoney(12_500), "$12.5K");
  assert.equal(compactMoney(50_000), "$50K");
  assert.equal(compactMoney(250_000), "$250K");
  assert.equal(compactMoney(1_000_000), "$1M");
  assert.equal(compactMoney(1_500_000), "$1.5M");
  assert.equal(compactMoney(999_999), "$1M");
  assert.equal(compactMoney(999), "$999");
  assert.equal(compactMoney(1_234), "$1.2K");
  assert.equal(compactMoney(Number.NaN), "$0");
});

test("runTag: Run 1 at the chosen size; a size change starts Run 2 at the new size", () => {
  const s = createInitialState(10_000, { starter: false });
  assert.equal(runTag(s), "Run 1 · $10K");
  const used = buy(s, { symbol: "AAPL", shares: 2, price: 100 });
  const next = changeAccountSize(used, 250_000, { endValue: 10_000 });
  assert.equal(runTag(next), "Run 2 · $250K");
  assert.equal(runTag({ ...s, startingSize: null, transactions: [] }), "Run 1");
});

test("share-card data carries the run tag", () => {
  let s = createInitialState(25_000, { starter: false });
  s = buy(s, { symbol: "MSFT", shares: 2, price: 100 });
  s = sell(s, { symbol: "MSFT", shares: 2, price: 120 });
  const tx = must(s.transactions[s.transactions.length - 1]);
  assert.equal(tradeCardData(s, tx.id)?.runLabel, "Run 1 · $25K");
});

/** Alpha of the first rgba() in a CSS block. */
function blockAlphas(css: string, selector: string): number[] {
  const re = new RegExp(`(^|\\n)${selector.replace(/[.[\]"=]/g, (c) => `\\${c}`)} \\{([^}]*)\\}`, "g");
  const out: number[] = [];
  for (const m of css.matchAll(re)) {
    const body = m[2] ?? "";
    const bg = body.match(/background:[^;]*;/)?.[0] ?? "";
    for (const a of bg.matchAll(/rgba\([^)]*,\s*([\d.]+)\)/g)) out.push(Number(a[1]));
  }
  return out;
}

test("dialogs: backdrop and panel are dark/opaque enough that page text doesn't show through", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const overlay = blockAlphas(css, ".modal-overlay");
  assert.ok(overlay.length > 0 && overlay.every((a) => a >= 0.78), `overlay alphas ${overlay}`);
  const panel = blockAlphas(css, ".modal");
  assert.ok(panel.length > 0 && panel.every((a) => a >= 0.95), `panel alphas ${panel}`);
  assert.match(css, /\.modal-overlay \{[^}]*backdrop-filter: blur\((\d+)px/);
  const blur = Number(css.match(/\.modal-overlay \{[^}]*backdrop-filter: blur\((\d+)px/)?.[1]);
  assert.ok(blur >= 8, "backdrop blur ≥ 8px");
  const light = css.match(/html\[data-theme="light"\] \.modal,\s*html\[data-theme="light"\] \.pilot-card \{[^}]*?rgba\([^)]*,\s*([\d.]+)\)/)?.[1];
  assert.ok(Number(light) >= 0.98, "light-theme dialog panel near-opaque");
  // The light-theme backdrop is darker than before (0.32).
  const lightOverlay = css.match(/html\[data-theme="light"\] \.modal-overlay \{[^}]*?rgba\([^)]*,\s*([\d.]+)\)/)?.[1];
  assert.ok(Number(lightOverlay) >= 0.45);
});

test("dialogs opened from inside frosted panels render into <body> (portal), so they aren't clipped", () => {
  const read = (f: string) => readFileSync(new URL(`../components/${f}`, import.meta.url), "utf8");
  assert.match(read("dialog.tsx"), /createPortal\(/);
  assert.match(read("share-card.tsx"), /createPortal\(<ShareCardDialog/);
  assert.match(read("feedback-sheet.tsx"), /createPortal\(<FeedbackSheet/);
});
