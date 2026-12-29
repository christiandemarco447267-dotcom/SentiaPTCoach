import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canAddJournalEntry,
  COMPARISON,
  FEATURES,
  FREE_COACH_PER_DAY,
  FREE_JOURNAL_LIMIT,
  journalLimit,
  limitEntries,
  PLAN_IDS,
  PLANS,
  planAllows,
  planAtLeast,
  planFromAccount,
  PRICING_FAQ,
  requiredPlan,
  upgradeLabel,
  type FeatureId,
} from "./plans";
import { fetchBillingAvailability, isStripeUrl, purchasesAllowed } from "./billing-client";
import { askAiCoach, CoachFallback } from "./ai-coach";
import { riskDeepDive } from "./risk-deep-dive";

const root = process.cwd();
const read = (...p: string[]) => readFileSync(join(root, ...p), "utf8");

// ---- plans / entitlements ------------------------------------------------------------

test("three plans with the approved prices, Elite marked most popular", () => {
  assert.deepEqual(PLAN_IDS, ["free", "base", "elite"]);
  assert.equal(PLANS.free.price, 0);
  assert.equal(PLANS.base.price, 4.99);
  assert.equal(PLANS.elite.price, 14.99);
  assert.equal(PLANS.base.priceLabel, "$4.99");
  assert.equal(PLANS.elite.priceLabel, "$14.99");
  assert.equal(PLANS.elite.popular, true);
  assert.ok(!PLANS.base.popular && !PLANS.free.popular);
});

test("plan order: elite ⊇ base ⊇ free", () => {
  assert.ok(planAtLeast("elite", "base") && planAtLeast("base", "free") && planAtLeast("free", "free"));
  assert.ok(!planAtLeast("free", "base") && !planAtLeast("base", "elite"));
  for (const id of Object.keys(FEATURES) as FeatureId[]) {
    assert.equal(planAllows("free", id), false, `free must not unlock ${id}`);
    assert.equal(planAllows("elite", id), true, `elite unlocks ${id}`);
    assert.equal(planAllows("base", id), FEATURES[id].plan === "base", `base vs ${id}`);
  }
});

test("each slot is in the approved tier", () => {
  const base: FeatureId[] = ["coachUnlimited", "journalFull", "csvExport", "reportCardFull", "challenges", "tradeChecklist", "tradeReview"];
  const elite: FeatureId[] = ["coachElite", "timeMachine", "priceAlerts", "leagues", "advancedAnalytics", "eliteBadge"];
  for (const f of base) assert.equal(requiredPlan(f), "base", f);
  for (const f of elite) assert.equal(requiredPlan(f), "elite", f);
  assert.equal(upgradeLabel("timeMachine"), "Upgrade to Elite");
  assert.equal(upgradeLabel("csvExport"), "Upgrade to Base");
});

test("account plan parsing: anything unknown is free", () => {
  assert.equal(planFromAccount(null), "free");
  assert.equal(planFromAccount({}), "free");
  assert.equal(planFromAccount({ plan: "gold" }), "free");
  assert.equal(planFromAccount({ plan: "base" }), "base");
  assert.equal(planFromAccount({ plan: "elite" }), "elite");
});

test("free journal shows the latest 10 and allows new entries until 10", () => {
  assert.equal(FREE_JOURNAL_LIMIT, 10);
  assert.equal(journalLimit("free"), 10);
  assert.equal(journalLimit("base"), null);
  const items = Array.from({ length: 14 }, (_, i) => i);
  assert.deepEqual(limitEntries(items, "free"), { visible: items.slice(0, 10), locked: 4 });
  assert.deepEqual(limitEntries(items, "base"), { visible: items, locked: 0 });
  assert.deepEqual(limitEntries(items.slice(0, 3), "free"), { visible: [0, 1, 2], locked: 0 });
  assert.equal(canAddJournalEntry("free", 9), true);
  assert.equal(canAddJournalEntry("free", 10), false);
  assert.equal(canAddJournalEntry("base", 500), true);
});

test("the app and the worker agree on the free AI coach allowance", () => {
  assert.equal(FREE_COACH_PER_DAY, 5);
  const worker = read("worker", "src", "plans.ts");
  assert.match(worker, new RegExp(`FREE_COACH_PER_DAY = ${FREE_COACH_PER_DAY};`));
  assert.match(worker, /export type PlanId = "free" \| "base" \| "elite";/);
});

test("comparison table and FAQ cover the promises", () => {
  const labels = COMPARISON.flatMap((g) => g.rows.map((r) => r.label));
  for (const needle of ["AI coach", "Time Machine", "Leagues", "CSV export", "Price alerts", "Elite badge", "Weekly report card", "Trade journal"]) {
    assert.ok(labels.some((l) => l.includes(needle)), needle);
  }
  // Every row: free never gets more than base, base never more than elite.
  for (const r of COMPARISON.flatMap((g) => g.rows)) {
    if (r.free === true) assert.notEqual(r.base, false, r.label);
    if (r.base === true) assert.notEqual(r.elite, false, r.label);
  }
  const faq = PRICING_FAQ.map((f) => `${f.q} ${f.a}`).join(" ");
  for (const needle of [/cancel/i, /play money/i, /not investment/i, /App Store|store apps/i, /Stripe/]) assert.match(faq, needle);
});

// ---- billing client ----------------------------------------------------------------------

test("no buy buttons in the store apps; only Stripe URLs are opened", () => {
  assert.equal(purchasesAllowed(false), true);
  assert.equal(purchasesAllowed(true), false);
  assert.ok(isStripeUrl("https://checkout.stripe.com/c/pay/cs_test_123"));
  assert.ok(isStripeUrl("https://billing.stripe.com/p/session/abc"));
  assert.ok(!isStripeUrl("http://checkout.stripe.com/x"));
  assert.ok(!isStripeUrl("https://checkout.stripe.com.evil.example/x"));
  assert.ok(!isStripeUrl("javascript:alert(1)"));
});

test("billing availability follows /health (unreachable = launching soon)", async () => {
  const ok = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
  assert.equal(await fetchBillingAvailability(ok({ billing: true })), "available");
  assert.equal(await fetchBillingAvailability(ok({ billing: false })), "launching-soon");
  assert.equal(await fetchBillingAvailability(ok({})), "launching-soon");
  const down = (async () => {
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
  assert.equal(await fetchBillingAvailability(down), "launching-soon");
});

test("AI coach: sends the session token and reports the plan limit as an upgrade", async () => {
  let auth = "";
  const limited = (async (_url: string, init?: RequestInit) => {
    auth = new Headers(init?.headers).get("Authorization") ?? "";
    return new Response(JSON.stringify({ error: "You've used your 5 free AI coach chats for today.", limitReached: true, plan: "free", limit: 5, upgrade: true }), { status: 429 });
  }) as unknown as typeof fetch;
  const usage: unknown[] = [];
  await assert.rejects(
    askAiCoach("hi?", "", () => undefined, { fetchImpl: limited, token: "t".repeat(43), onUsage: (u) => usage.push(u) }),
    (e: unknown) => e instanceof CoachFallback && e.reason === "plan-limit",
  );
  assert.equal(auth, `Bearer ${"t".repeat(43)}`);
  assert.deepEqual(usage, [{ plan: "free", used: 5, limit: 5 }]);
  const burst = (async () => new Response(JSON.stringify({ error: "Slow down" }), { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(askAiCoach("hi?", "", () => undefined, { fetchImpl: burst, token: null }), (e: unknown) => e instanceof CoachFallback && e.reason === "rate-limited");
});

test("AI coach: reads today's usage from the response headers", async () => {
  const f = (async () =>
    new Response("ok", { status: 200, headers: { "X-Coach-Used": "2", "X-Coach-Limit": "5", "X-Coach-Plan": "free" } })) as unknown as typeof fetch;
  const usage: unknown[] = [];
  const text = await askAiCoach("hi?", "", () => undefined, { fetchImpl: f, token: null, onUsage: (u) => usage.push(u) });
  assert.equal(text, "ok");
  assert.deepEqual(usage, [{ plan: "free", used: 2, limit: 5 }]);
});

// ---- Elite risk deep-dive ------------------------------------------------------------------

test("risk deep-dive measures concentration without advice", () => {
  const h = (symbol: string, marketValue: number, gainPercent = 0) => ({ id: symbol, symbol, name: symbol, shares: 1, avgCost: 1, price: 1, hasQuote: true, marketValue, costBasis: 1, gain: 0, gainPercent, dayChange: 0, dayChangePercent: 0 });
  const r = riskDeepDive({ cash: 1000, total: 11000, holdings: [h("NVDA", 7000, -20), h("AAPL", 2000), h("MSFT", 1000)] });
  assert.equal(r.topHolding?.symbol, "NVDA");
  assert.equal(r.topHolding?.pct, 63.6);
  assert.equal(r.top3Pct, 90.9);
  assert.equal(r.cashPct, 9.1);
  assert.equal(r.holdings, 3);
  assert.ok(r.effectiveHoldings > 1 && r.effectiveHoldings < 3);
  assert.equal(r.deepLosers[0]?.symbol, "NVDA");
  assert.equal(r.level, "high");
  for (const n of r.notes) assert.doesNotMatch(n, /\b(you should|buy|sell)\b/i);
  // Five equal holdings sit exactly at the 20% single-position guide (Dec 29, 2026; 25% before).
  const balanced = riskDeepDive({ cash: 0, total: 500, holdings: [h("SPY", 100), h("VXUS", 100), h("BND", 100), h("VTI", 100), h("IEMG", 100)] });
  assert.equal(balanced.level, "low");
  assert.equal(balanced.effectiveHoldings, 5);
  const heavy = riskDeepDive({ cash: 0, total: 400, holdings: [h("SPY", 100), h("VXUS", 100), h("BND", 100), h("VTI", 100)] });
  assert.match(heavy.notes.join(" "), /above the ~20% single-position guideline/);
  assert.equal(riskDeepDive({ cash: 100, total: 100, holdings: [] }).topHolding, null);
});

// ---- UI gating (source guards: gated features show a locked state, never just vanish) ----------

test("Elite / Base pages are wrapped in PageGate with an upgrade path", () => {
  for (const [page, feature] of [
    ["time-machine", "timeMachine"],
    ["challenges", "challenges"],
  ] as const) {
    const src = read("src", "app", "app", page, "page.tsx");
    assert.match(src, /<PageGate/, page);
    assert.match(src, new RegExp(`feature="${feature}"`), page);
  }
  // Leagues gate inside the view: signed out → sign-in prompt; any signed-in plan can join by invite;
  // only Elite gets the Create form (Dec 21, 2026).
  const leagues = read("src", "components", "leagues-view.tsx");
  assert.match(leagues, /canCreate=\{plan\.can\("leagues"\)\}/);
  assert.match(leagues, /\{canCreate \? createForm : null\}/);
  assert.match(leagues, /<UpgradeButton feature="leagues"/);
  const gate = read("src", "components", "plan-gate.tsx");
  assert.match(gate, /export function UpgradeCard/);
  assert.match(gate, /href=\{pricingHref\(feature\)\}/);
  // Store builds get an explanation, never a buy link.
  assert.match(gate, /if \(!purchasable\)/);
});

test("feature-level gates are in place", () => {
  const checks: [string[], RegExp[]][] = [
    [["src", "components", "journal-view.tsx"], [/limitEntries\(reviewed, plan\)/, /can\("csvExport"\)/, /canAddJournalEntry/]],
    [["src", "components", "report-card-view.tsx"], [/can\("reportCardFull"\)/, /feature="reportCardFull"/]],
    [["src", "components", "trade-view.tsx"], [/can\("tradeChecklist"\)/, /can\("tradeReview"\)/]],
    [["src", "components", "watchlist-view.tsx"], [/can\("priceAlerts"\)/, /feature="priceAlerts"/]],
    [["src", "components", "portfolio-view.tsx"], [/feature="advancedAnalytics"/]],
    [["src", "components", "coach-view.tsx"], [/feature="coachUnlimited"/, /fetchCoachUsage/]],
    [["src", "components", "settings-view.tsx"], [/<PlanBillingPanel/, /feature="priceAlerts"/]],
    [["src", "components", "settings-extras.tsx"], [/can\("csvExport"\)/, /can\("tradeChecklist"\)/]],
  ];
  for (const [path, patterns] of checks) {
    const src = read(...path);
    for (const p of patterns) assert.match(src, p, `${path.at(-1)}: ${p}`);
  }
});

test("pricing is linked from the landing nav, menu, footer and sitemap", () => {
  const header = read("src", "components", "landing-header.tsx");
  assert.equal((header.match(/href="\/pricing"/g) ?? []).length, 2);
  assert.match(read("src", "components", "site-footer.tsx"), /href="\/pricing"/);
  assert.match(read("src", "components", "app-shell.tsx"), /href="\/pricing"/);
  assert.match(read("src", "app", "sitemap.ts"), /path: "\/pricing"/);
  const terms = read("src", "app", "terms", "page.tsx");
  assert.match(terms, /id="subscriptions"/);
  assert.match(terms, /renew automatically/);
  assert.match(terms, /Stripe/);
  assert.match(read("src", "app", "privacy", "page.tsx"), /<strong>Stripe<\/strong> processes payments/);
});
