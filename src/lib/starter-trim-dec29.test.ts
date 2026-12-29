// Dec 29, 2026: existing accounts and the 20% starter VTI (starter-trim.ts).
// Path 1 (VTI still the untouched starter lot, no league): sold down to ≤ 20% once, at the live price,
// $0 costs, one "Starter rebalance (20% guide)" sell that is not a decision.
// Path 2 (traded VTI, or in a league): nothing sold; a one-time Trim card with the exact shares.
// Plus idempotency, guests (the saved copy) and signed-in sync against the real Worker in-process.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync } from "node:fs";
import { adoptRevision, fetchAccountState, resetRevision, saveAccountState } from "./account-sync";
import { winRate } from "./benchmark";
import { biasReport, closedTrades, detectBiasEvents, isDecisionTrade, STARTER_REBALANCE_NOTE as BIAS_NOTE } from "./biases";
import { tradesOn } from "./check-in";
import { assessState } from "./experience";
import { isUntouchedStart } from "./past-runs";
import { realizedPnl, summarizePortfolio } from "./portfolio";
import { buildWeeklyReport, weekKey } from "./report-card";
import { moodStats } from "./moods";
import {
  applyStarterTrim20,
  dismissTrimCard,
  isStarterRebalanceTx,
  rebalanceTxId,
  STARTER_REBALANCE_NOTE,
  STARTER_TRIM_TOAST,
  trimCardPlan,
  trimCardTitle,
  trimSellHref,
  vtiTrimPlan,
  vtiUntouched,
} from "./starter-trim";
import { buy, createInitialState, parseStoredState, sell, serializeState, STARTER_NOTES, updateSettings } from "./storage";
import { tradeEditBlock } from "./trade-edit";
import { flushOutbox, markLogged, queueNewRecords, resetTradeLogCache } from "./trade-log";
import { AppStateSchema, type AppState, type Quote } from "./types";
import { workerTestGate } from "./worker-test-gate";

/** The value, or a failed test when it is missing (null or undefined). */
function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) throw new Error(`expected ${what} to be present`);
  return value;
}

const LIVE = { VTI: 362.76, VXUS: 77.97, BND: 70.66 } as const;
const r2 = (v: number) => Math.round(v * 100) / 100;
const live = (prices: Record<string, number> = LIVE, source: Quote["source"] = "live"): Quote[] =>
  Object.entries(prices).map(([symbol, price]) => ({ symbol, price, previousClose: price, changePercent: 0, source }));

/** An account made before Dec 29, 2026: $50K, 50 VTI @ $245.50 (25%), 68 VXUS @ $58.20, 48 BND @ $72.10. */
function oldStyle(): AppState {
  const s = createInitialState(50_000, { prices: { VTI: 245.5, VXUS: 58.2, BND: 72.1 } });
  const shares: Record<string, number> = { VTI: 50, VXUS: 68, BND: 48 };
  let cash = 50_000;
  const transactions = s.transactions.map((tx) => {
    if (tx.type === "deposit") return tx;
    const n = must(shares[tx.symbol ?? ""]);
    const amount = r2(n * (tx.price ?? 0));
    cash = r2(cash - amount);
    return { ...tx, shares: n, amount, cashAfter: cash };
  });
  const holdings = s.holdings.map((h) => ({ ...h, shares: must(shares[h.symbol]) }));
  const out = { ...s, cash, holdings, transactions };
  assert.ok(AppStateSchema.safeParse(out).success);
  return out;
}
const vti = (s: AppState) => s.holdings.find((h) => h.symbol === "VTI");
const vtiPct = (s: AppState, prices: Record<string, number> = LIVE) => {
  const total = s.cash + s.holdings.reduce((sum, h) => sum + h.shares * (prices[h.symbol] ?? h.avgCost), 0);
  return ((vti(s)?.shares ?? 0) * (prices.VTI ?? 0)) / total;
};

test("the note is the same everywhere it is mirrored", () => {
  assert.equal(STARTER_REBALANCE_NOTE, "Starter rebalance (20% guide)");
  assert.equal(STARTER_NOTES.rebalance, STARTER_REBALANCE_NOTE);
  assert.equal(BIAS_NOTE, STARTER_REBALANCE_NOTE);
  assert.equal(STARTER_TRIM_TOAST, "We trimmed your starter VTI to 20% to match the new sizing guide.");
});

test("path 1: an untouched 25% starter (no league) is trimmed to ≤ 20% at the live price, $0 costs", () => {
  const s = oldStyle();
  assert.equal(vtiUntouched(s), true);
  assert.ok(vtiPct(s) > 0.3, "starts ~32% at live prices");
  const plan = must(vtiTrimPlan(s, live()));
  assert.equal(plan.shares, 19);
  assert.equal(plan.keep, 31);
  const { state, outcome } = applyStarterTrim20(s, live());
  assert.equal(outcome, "trimmed");
  assert.ok(AppStateSchema.safeParse(state).success);
  assert.equal(must(vti(state)).shares, 31);
  assert.ok(vtiPct(state) <= 0.2, `VTI ${vtiPct(state)}`);
  assert.ok(vtiPct(state) > 0.19, "rounded down by whole shares only");
  assert.equal(state.cash, r2(s.cash + 19 * 362.76), "proceeds to cash, no fee");
  const tx = must(state.transactions.at(-1));
  assert.equal(tx.type, "sell");
  assert.equal(tx.note, "Starter rebalance (20% guide)");
  assert.equal(tx.price, 362.76);
  assert.equal(tx.shares, 19);
  assert.equal(tx.fee, undefined);
  assert.equal(tx.slippagePct, undefined);
  assert.equal(tx.thesisId, undefined, "no thesis link (no celebration or share card)");
  assert.equal(tx.realizedGain, r2((362.76 - 245.5) * 19));
  const starterBuy = must(s.transactions.find((t) => t.type === "buy" && t.symbol === "VTI"));
  assert.equal(tx.id, rebalanceTxId(starterBuy.id));
  assert.match(tx.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(state.achievements.starterTrim20, "trimmed");
  // The other starter funds are untouched.
  for (const sym of ["VXUS", "BND"]) assert.deepEqual(state.holdings.find((h) => h.symbol === sym), s.holdings.find((h) => h.symbol === sym));
  // No Trim card after an automatic trim.
  assert.equal(trimCardPlan(state, live()), null);
});

test("path 1 keeps costs at $0 even with realistic mode on", () => {
  const s = updateSettings(oldStyle(), { realisticMode: true, commission: 5, slippagePct: 0.5 });
  const { state, outcome } = applyStarterTrim20(s, live());
  assert.equal(outcome, "trimmed");
  const tx = must(state.transactions.at(-1));
  assert.equal(tx.price, 362.76);
  assert.equal(tx.fee, undefined);
  assert.equal(state.cash, r2(s.cash + 19 * 362.76));
});

test("the rebalance is not a decision: biases, report cards, check-ins, win rate, moods, coach P&L picks", () => {
  const s = oldStyle();
  const { state } = applyStarterTrim20(s, live());
  const tx = must(state.transactions.at(-1));
  assert.equal(isStarterRebalanceTx(tx), true);
  assert.equal(isDecisionTrade(tx), false);
  assert.equal(detectBiasEvents(state.transactions).length, 0);
  assert.equal(biasReport(state.transactions).trades, 0);
  assert.equal(closedTrades(state.transactions).length, 0);
  assert.equal(winRate(state.transactions).closed, 0);
  assert.equal(moodStats(state.transactions).reduce((n, m) => n + m.closed, 0), 0);
  const today = tx.createdAt.slice(0, 10);
  assert.equal(tradesOn(state.transactions, today).filter(isStarterRebalanceTx).length, 0, "not a trade for the daily check-in");
  assert.equal(buildWeeklyReport(state, weekKey(new Date(tx.createdAt))).trades, 0);
  assert.equal(assessState(state).tier, assessState(s).tier, "experience level unchanged");
  // Still an untouched starter (sign-up can re-seed it), and it can't be edited.
  assert.equal(isUntouchedStart(state), true);
  assert.match(must(tradeEditBlock(state, tx)), /starter positions can't be edited/);
  // Accounting stays whole: realized P&L includes it, total value unchanged.
  assert.equal(r2(realizedPnl(state)), r2((362.76 - 245.5) * 19));
  assert.equal(r2(summarizePortfolio(state, live()).total), r2(summarizePortfolio(s, live()).total));
});

test("idempotent: runs once; an older app dropping the flag never sells twice", () => {
  const first = applyStarterTrim20(oldStyle(), live()).state;
  const again = applyStarterTrim20(first, live({ VTI: 500, VXUS: 80, BND: 70 }));
  assert.equal(again.outcome, null);
  assert.equal(again.state, first, "same object: nothing to do");
  // A device whose older app stripped the unknown flag still sees the rebalance record.
  const stripped = { ...first, achievements: { ...first.achievements, starterTrim20: undefined } };
  const rerun = applyStarterTrim20(stripped, live({ VTI: 500, VXUS: 80, BND: 70 }));
  assert.equal(rerun.outcome, "trimmed");
  assert.equal(rerun.state.transactions.filter(isStarterRebalanceTx).length, 1);
  assert.equal(must(vti(rerun.state)).shares, 31);
});

test("waits for real live prices for every holding (never demo, saved/delayed, or partial quotes)", () => {
  const s = oldStyle();
  for (const quotes of [[], live(LIVE, "demo"), live(LIVE, "delayed"), live({ VTI: 362.76, VXUS: 77.97 })]) {
    const r = applyStarterTrim20(s, quotes);
    assert.equal(r.outcome, null);
    assert.equal(r.state, s);
  }
});

test("path 2: an account that traded VTI keeps its shares and gets a one-time Trim card", () => {
  const traded = buy(oldStyle(), { symbol: "VTI", shares: 1, price: 300 });
  assert.equal(vtiUntouched(traded), false);
  const { state, outcome } = applyStarterTrim20(traded, live());
  assert.equal(outcome, "offered");
  assert.deepEqual(state.holdings, traded.holdings, "nothing sold");
  assert.equal(state.cash, traded.cash);
  assert.equal(state.transactions.length, traded.transactions.length);
  const card = must(trimCardPlan(state, live()));
  // 51 VTI; total 57,138.24 − 300 + 362.76 → 20% = 11,440.20 → keep 31, sell 20.
  assert.equal(card.shares, 20);
  assert.equal(trimCardTitle(card), "VTI is 32% of your portfolio. Trim to 20%?");
  assert.equal(trimSellHref(card.shares), "/app/trade/?symbol=VTI&side=sell&shares=20&focus=shares");
  // Selling exactly those shares brings VTI to ≤ 20%.
  const sold = sell(state, { symbol: "VTI", shares: card.shares, price: 362.76 });
  assert.ok(vtiPct(sold) <= 0.2);
  assert.equal(trimCardPlan(sold, live()), null, "card goes away once VTI is ≤ 20%");
  // Dismissed = gone for good.
  const dismissed = dismissTrimCard(state);
  assert.equal(dismissed.achievements.starterTrimCardDismissed, true);
  assert.equal(trimCardPlan(dismissed, live()), null);
  assert.equal(dismissTrimCard(dismissed), dismissed);
  // Never decided twice.
  assert.equal(applyStarterTrim20(state, live()).state, state);
});

test("path 2: a sold-some-VTI account and an account with a VTI order also get the card, not a sale", () => {
  const soldSome = sell(oldStyle(), { symbol: "VTI", shares: 2, price: 360 });
  assert.equal(applyStarterTrim20(soldSome, live()).outcome, "offered");
  const withOrder = { ...oldStyle(), orders: [{ id: "11111111-1111-4111-8111-111111111111", symbol: "VTI", side: "sell" as const, type: "stop" as const, shares: 5, triggerPrice: 300, status: "open" as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] };
  assert.ok(AppStateSchema.safeParse(withOrder).success);
  assert.equal(applyStarterTrim20(withOrder, live()).outcome, "offered");
});

test("path 2: an untouched starter in a league is not sold (league scoring), card instead", () => {
  const inLeague = { ...oldStyle(), leagues: ["ABCD23"] };
  assert.ok(AppStateSchema.safeParse(inLeague).success, "league code valid");
  const { state, outcome } = applyStarterTrim20(inLeague, live());
  assert.equal(outcome, "offered");
  assert.deepEqual(state.holdings, inLeague.holdings);
  assert.equal(must(trimCardPlan(state, live())).shares, 19);
});

test("none: new 20% accounts, cash-only accounts, and VTI already ≤ 20%", () => {
  const fresh = createInitialState();
  assert.equal(applyStarterTrim20(fresh, live()).outcome, "none");
  const cashOnly = createInitialState(50_000, { starter: false });
  assert.equal(applyStarterTrim20(cashOnly, live()).outcome, "none");
  // An old account whose VTI fell enough is left alone.
  const fell = applyStarterTrim20(oldStyle(), live({ VTI: 150, VXUS: 77.97, BND: 70.66 }));
  assert.equal(fell.outcome, "none");
  assert.equal(trimCardPlan(fell.state, live()), null, "no card for 'none'");
});

test("guest: the decision and the rebalance survive a save and reload on the device", () => {
  const { state } = applyStarterTrim20(oldStyle(), live());
  const back = must(parseStoredState(serializeState(state)));
  assert.equal(back.achievements.starterTrim20, "trimmed");
  assert.equal(back.transactions.filter(isStarterRebalanceTx).length, 1);
  assert.equal(applyStarterTrim20(back, live()).state, back, "no second run after reload");
  const offered = applyStarterTrim20({ ...oldStyle(), leagues: ["ABCD23"] }, live()).state;
  const offeredBack = must(parseStoredState(serializeState(dismissTrimCard(offered))));
  assert.equal(offeredBack.achievements.starterTrim20, "offered");
  assert.equal(offeredBack.achievements.starterTrimCardDismissed, true);
});

// ---- signed in: the real Worker in-process (same harness as ledger-sync-dec23.test.ts) ----

type Handle = (req: Request, env: Record<string, unknown>, ctx: unknown, f: typeof fetch, now: number) => Promise<Response>;
const workerDir = path.resolve(__dirname, "..", "..", "worker", "src");
const workerDeps = existsSync(path.resolve(workerDir, "..", "node_modules", "@simplewebauthn", "server"));
const withWorker = workerTestGate(workerDeps);
class MemKV {
  store = new Map<string, string>();
  async get(key: string, type?: string) {
    const v = this.store.get(key);
    if (v === undefined) return null;
    return type === "json" ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list({ prefix = "" }: { prefix?: string }) {
    return { keys: [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true, cursor: "" };
  }
}
class MemStorage {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? (this.m.get(k) as string) : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}
let env: Record<string, unknown>;
let handle: Handle;
let lastCode = "";
const realFetch = globalThis.fetch;
const workerFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
  lastCode = body.text?.match(/Your code: (\d{6})/)?.[1] ?? lastCode;
  return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
}) as typeof fetch;
async function api(p: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: "https://sentiacoach.com", "CF-Connecting-IP": "203.0.113.29" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handle(new Request(`https://api.sentiacoach.com${p}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} }, workerFetch, Date.now());
  return (await res.json()) as Record<string, unknown>;
}
beforeEach(async () => {
  if (!workerDeps) return;
  ({ handle } = (await import(path.join(workerDir, "index.ts"))) as { handle: Handle });
  const accounts = (await import(path.join(workerDir, "accounts.ts"))) as { resetAccountLimiters: () => void };
  accounts.resetAccountLimiters();
  env = { SENTIA_KV: new MemKV(), RESEND_API_KEY: "re_test", ALLOWED_ORIGINS: "https://sentiacoach.com" };
  resetTradeLogCache();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    headers.set("Origin", "https://sentiacoach.com");
    headers.set("CF-Connecting-IP", "203.0.113.30");
    return handle(new Request(url, { method: init?.method, headers, body: init?.body }), env, { waitUntil() {} }, workerFetch, Date.now());
  }) as typeof fetch;
});
test.after(() => {
  globalThis.fetch = realFetch;
});
async function newAccount(email: string) {
  await api("/auth/signup", { email, password: "a long passphrase" });
  const s = await api("/auth/verify", { email, code: lastCode });
  const uid = (s.account as { id: string }).id;
  resetRevision(uid);
  return { token: s.token as string, uid };
}
async function save(state: AppState, uid: string, token: string, storage: MemStorage) {
  queueNewRecords(storage, uid, state);
  await flushOutbox(uid, token, storage);
  await saveAccountState(state, uid, token, storage);
}
const tick = () => new Promise((r) => setTimeout(r, 3));

test("signed in end to end: the trim syncs (log + copy + flag); a second device never sells again", withWorker, async () => {
  const { token, uid } = await newAccount("trim-sync@example.com");
  const phone = new MemStorage();
  const laptop = new MemStorage();
  const before = oldStyle();
  await save(before, uid, token, phone);
  const rev = (await fetchAccountState(uid, token)).revision;
  markLogged(laptop, uid, before);
  await tick();
  // The phone sees live prices first and trims; its record and copy reach the account.
  const trimmed = applyStarterTrim20(before, live()).state;
  await save(trimmed, uid, token, phone);
  resetRevision(uid);
  const acct = (await fetchAccountState(uid, token)).state as AppState;
  assert.equal(acct.achievements.starterTrim20, "trimmed");
  assert.equal(acct.transactions.filter(isStarterRebalanceTx).length, 1);
  assert.equal(must(vti(acct)).shares, 31);
  // The laptop (old copy, older revision) trims too at a different price, with the same derived id.
  adoptRevision(uid, must(rev));
  const laptopTrim = applyStarterTrim20(before, live({ VTI: 365, VXUS: 77.97, BND: 70.66 })).state;
  assert.equal(must(laptopTrim.transactions.at(-1)).id, must(trimmed.transactions.at(-1)).id);
  try {
    await save(laptopTrim, uid, token, laptop);
  } catch {
    // the account's newer copy wins (the store adopts it)
  }
  resetRevision(uid);
  const final = (await fetchAccountState(uid, token)).state as AppState;
  assert.equal(final.transactions.filter(isStarterRebalanceTx).length, 1, "one rebalance, never two");
  assert.equal(must(vti(final)).shares, 31);
  assert.equal(applyStarterTrim20(final, live()).state, final, "the account copy is decided");
});
