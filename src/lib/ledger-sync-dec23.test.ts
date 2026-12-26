// Dec 23, 2026: regression tests for the product assessment's trade-ledger, history and sync
// findings (F01, F02, F04–F10, F26, F27, F29, F38–F40, F42, F45, F54, F55, F59). Each test
// reproduces the reported scenario; the ones marked "end to end" run the app's sync code against
// the real Worker code in-process (skipped when worker/ dependencies aren't installed).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import * as sync from "./account-sync";
import { adoptRevision, clearPendingIfSaved, decideInitialState, fetchAccountState, pendingKey, pollAccountState, resetRevision, saveAccountState, writePending } from "./account-sync";
import { benchmarkSeries, capSnapshots, neverSoldIndex, priceObservations } from "./benchmark";
import { realizedPnl, summarizePortfolio } from "./portfolio";
import * as storageMod from "./storage";
import { buy, createInitialState, deposit, reviewTrade, saveProfile, sell, setProfileName, startFresh } from "./storage";
import * as tradeLog from "./trade-log";
import { flushOutbox, markLogged, queueNewRecords, resetTradeLogCache } from "./trade-log";
import type { AppState, PerfSnapshot, Quote, ReplaySession } from "./types";
import { workerTestGate } from "./worker-test-gate";
import { must } from "./test-must";

// ---- the Worker, in-process (same harness as trade-log-dec20.test.ts) ------------------------------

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

let kv: MemKV;
let env: Record<string, unknown>;
let handle: Handle;
let lastCode = "";
let calls: { path: string; type: string; bytes: number; keepalive: boolean }[] = [];
const realFetch = globalThis.fetch;
const workerFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
  lastCode = body.text?.match(/Your code: (\d{6})/)?.[1] ?? lastCode;
  return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
}) as typeof fetch;

async function api(p: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: "https://sentiacoach.com", "CF-Connecting-IP": "203.0.113.9" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handle(new Request(`https://api.sentiacoach.com${p}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, { waitUntil() {} }, workerFetch, Date.now());
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(async () => {
  if (!workerDeps) return;
  ({ handle } = (await import(path.join(workerDir, "index.ts"))) as { handle: Handle });
  const accounts = (await import(path.join(workerDir, "accounts.ts"))) as { resetAccountLimiters: () => void };
  accounts.resetAccountLimiters();
  kv = new MemKV();
  env = { SENTIA_KV: kv, RESEND_API_KEY: "re_test", ALLOWED_ORIGINS: "https://sentiacoach.com" };
  calls = [];
  resetTradeLogCache();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    calls.push({ path: `${init?.method ?? "GET"} ${new URL(url).pathname}`, type: headers.get("Content-Type") ?? "", bytes: typeof raw === "string" ? Buffer.byteLength(raw) : raw instanceof Uint8Array ? raw.byteLength : 0, keepalive: Boolean(init?.keepalive) });
    headers.set("Origin", "https://sentiacoach.com");
    headers.set("CF-Connecting-IP", "203.0.113.10");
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

/** Save, accepting the account's copy when the server says it wins (as the store does). */
async function saveOrAdopt(state: AppState, uid: string, token: string, storage: MemStorage): Promise<AppState> {
  try {
    await save(state, uid, token, storage);
    return state;
  } catch (error) {
    if (error instanceof sync.RemoteNewerError) return error.remote;
    throw error;
  }
}

/** The bits of worker/src/trade-log.ts these tests call (typed loosely: the app build has no Workers types). */
type WorkerTradeLog = {
  seedLogFromState: (state: unknown, now: number) => unknown;
  mergeLogIntoState: (state: unknown, doc: unknown, now: number) => { state: { cash: number; holdings: unknown[] } };
  cleanTx: (raw: unknown) => unknown;
};

const tick = () => new Promise((r) => setTimeout(r, 3));
/** A function that exists only once the fix is in (so the same test reproduces the bug before it). */
const optional = <T>(mod: object, name: string): T | undefined => (mod as Record<string, unknown>)[name] as T | undefined;

function account(cash = 1000): AppState {
  return startFresh(saveProfile(createInitialState(), { name: "Christian" }), cash);
}

// ---- F45: two sales of one share can create extra cash --------------------------------------------

test("F45 end to end: the same share sold on two devices leaves $1,000, not $1,100", withWorker, async () => {
  const { token, uid } = await newAccount("f45a@example.com");
  const phone = new MemStorage();
  const laptop = new MemStorage();
  const start = account(1000);
  await save(start, uid, token, phone);
  await tick();
  const bought = buy(start, { symbol: "ACME", shares: 1, price: 100 });
  await save(bought, uid, token, phone);
  const rev = sync.knownRevision(uid);
  markLogged(laptop, uid, bought);
  await tick();
  // The phone sells the share and saves.
  await save(sell(bought, { symbol: "ACME", shares: 1, price: 100 }), uid, token, phone);
  await tick();
  // The laptop still shows the share (it read the account before the sale) and sells it too.
  adoptRevision(uid, rev);
  await saveOrAdopt(sell(bought, { symbol: "ACME", shares: 1, price: 100 }), uid, token, laptop);
  resetRevision(uid);
  const final = (await fetchAccountState(uid, token)).state as AppState;
  assert.equal(final.cash, 1000);
  assert.equal(final.holdings.length, 0);
  // The second sale is kept as an informational entry that moved no money.
  assert.ok(final.transactions.some((t) => t.type === "order" && /wasn't applied/.test(t.note)));
});

test("F45 end to end: two $800 buys from $1,000 on two devices: only one goes through", withWorker, async () => {
  const { token, uid } = await newAccount("f45b@example.com");
  const phone = new MemStorage();
  const laptop = new MemStorage();
  const start = account(1000);
  await save(start, uid, token, phone);
  const rev = sync.knownRevision(uid);
  markLogged(laptop, uid, start);
  await tick();
  await save(buy(start, { symbol: "AAA", shares: 8, price: 100 }), uid, token, phone);
  await tick();
  adoptRevision(uid, rev);
  await saveOrAdopt(buy(start, { symbol: "BBB", shares: 8, price: 100 }), uid, token, laptop);
  resetRevision(uid);
  const final = (await fetchAccountState(uid, token)).state as AppState;
  assert.equal(final.cash, 200);
  assert.equal(final.holdings.length, 1);
});

test("F45: the Worker's merge never applies an impossible sale (unit)", withWorker, async () => {
  const tl = (await import(path.join(workerDir, "trade-log.ts"))) as WorkerTradeLog;
  const s = account(1000);
  const b = buy(s, { symbol: "ACME", shares: 1, price: 100 });
  const s1 = sell(b, { symbol: "ACME", shares: 1, price: 100 });
  const s2 = sell(b, { symbol: "ACME", shares: 1, price: 100 });
  const doc = tl.seedLogFromState(JSON.parse(JSON.stringify(s2)), Date.now());
  const merged = tl.mergeLogIntoState(JSON.parse(JSON.stringify(s1)), doc, Date.now());
  assert.equal(merged.state.cash, 1000);
  assert.equal((merged.state.holdings as unknown[]).length, 0);
});

// ---- F01 / F59: the 1,000-entry list can't erase lifetime profit or the paid journal ---------------

test("F01: lifetime profit survives 1,000 later deposits (gain and loss)", () => {
  for (const [sellPrice, profit] of [
    [110, 10],
    [90, -10],
  ] as const) {
    let s = account(1000);
    s = buy(s, { symbol: "ACME", shares: 1, price: 100 });
    s = sell(s, { symbol: "ACME", shares: 1, price: sellPrice });
    assert.equal(realizedPnl(s), profit);
    const cashBefore = s.cash;
    for (let i = 0; i < 1000; i += 1) s = deposit(s, 1);
    assert.equal(s.transactions.length, 1000);
    assert.equal(s.cash, cashBefore + 1000);
    assert.equal(realizedPnl(s), profit, "the sale rolled off the list but its profit stays");
  }
});

test("F59: plans and reviews stay in the journal after 1,000 later deposits", () => {
  let s = account(10_000);
  s = buy(s, { symbol: "ACME", shares: 1, price: 100 }, "", { plan: { why: "Earnings momentum", exit: "Below $90", risk: 10 } });
  s = sell(s, { symbol: "ACME", shares: 1, price: 105 });
  const sellId = must(s.transactions[s.transactions.length - 1]).id;
  s = reviewTrade(s, sellId, { rating: 4, lesson: "Stuck to the plan" });
  for (let i = 0; i < 1000; i += 1) s = deposit(s, 1);
  const journal = optional<(st: AppState) => AppState["transactions"]>(storageMod, "journalTrades")?.(s) ?? s.transactions;
  assert.ok(journal.some((t) => t.type === "buy" && t.plan?.why === "Earnings momentum"), "plan kept");
  assert.ok(journal.some((t) => t.type === "sell" && t.review?.lesson === "Stuck to the plan"), "review kept");
});

// ---- F39: equivalent sales show the same profit ---------------------------------------------------

test("F39: three 1-share sells realize the same $4.00 as one 3-share sell", () => {
  let s = account(1000);
  for (const price of [100, 101, 101]) s = buy(s, { symbol: "ACME", shares: 1, price });
  const together = sell(s, { symbol: "ACME", shares: 3, price: 102 });
  let apart = s;
  for (let i = 0; i < 3; i += 1) apart = sell(apart, { symbol: "ACME", shares: 1, price: 102 });
  assert.equal(realizedPnl(together), 4);
  assert.equal(realizedPnl(apart), 4);
  assert.equal(apart.cash, together.cash);
});

// ---- F02: a shortened chart keeps the same return ---------------------------------------------------

test("F02: thinning the chart doesn't double the return after a deposit", () => {
  const t = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString();
  const pts: PerfSnapshot[] = [
    { t: t(0), value: 100, spy: 500, flow: 0, src: "live" },
    { t: t(1), value: 200, spy: 500, flow: 100, src: "live" },
    { t: t(2), value: 220, spy: 500, flow: 0, src: "live" },
  ];
  const ret = (list: PerfSnapshot[]) => benchmarkSeries(list).at(-1)!.portfolio - 100;
  assert.ok(Math.abs(ret(pts) - 10) < 1e-9);
  // 501 points, the deposit point among the older half: the app shortens the series.
  const flat = Array.from({ length: 498 }, (_, i) => ({ t: t(3 + i), value: 220, spy: 500, flow: 0, src: "live" as const }));
  const long = [...pts, ...flat];
  // The series as the app records it carries its index (maybeRecordSnapshot); capSnapshots fills it for older saves.
  const capped = capSnapshots(long, 500);
  assert.ok(capped.length <= 500);
  assert.ok(Math.abs(ret(capped) - 10) < 1e-6, `return after thinning: ${ret(capped)}`);
  // Thinning again (many more points) still keeps it.
  const longer = [...capped, ...Array.from({ length: 400 }, (_, i) => ({ t: t(1000 + i), value: 220, spy: 500, flow: 0, src: "live" as const }))];
  assert.ok(Math.abs(ret(capSnapshots(longer, 500)) - 10) < 1e-6);
});

test("F02: thinning never brings an older price feed back into the chart", () => {
  const t = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
  const demo = Array.from({ length: 300 }, (_, i) => ({ t: t(i), value: 100 + i, spy: 500, flow: 0, src: "demo" as const }));
  const live = Array.from({ length: 300 }, (_, i) => ({ t: t(300 + i), value: 1000, spy: 600, flow: 0, src: "live" as const }));
  const capped = capSnapshots([...demo, ...live], 500);
  assert.ok(capped.every((p) => p.src === "live"));
});

// ---- F26: the "if you never sold" line is computed in one pass --------------------------------------

test("F26: ghost line for 500 buy/sell pairs is fast and matches the straightforward calculation", () => {
  const base = Date.UTC(2026, 0, 1);
  const txs: AppState["transactions"] = [];
  const snaps: PerfSnapshot[] = [];
  for (let i = 0; i < 500; i += 1) {
    const at = (m: number) => new Date(base + (i * 10 + m) * 60_000).toISOString();
    const p = 100 + Math.sin(i) * 10;
    txs.push({ id: `00000000-0000-4000-8000-${String(i * 2).padStart(12, "0")}`, type: "buy", symbol: "ACME", shares: 1, price: p, amount: p, cashAfter: 0, note: "", createdAt: at(1) });
    txs.push({ id: `00000000-0000-4000-8000-${String(i * 2 + 1).padStart(12, "0")}`, type: "sell", symbol: "ACME", shares: 1, price: p + 1, amount: p + 1, realizedGain: 1, cashAfter: 0, note: "", createdAt: at(5) });
    snaps.push({ t: at(7), value: 100_000 + i, spy: 500, flow: 0, src: "live" });
  }
  const quotes: Quote[] = [{ symbol: "ACME", price: 105, changePercent: 0, previousClose: 105, source: "live" }];
  const now = base + 10_000 * 60_000;
  const started = performance.now();
  const fast = neverSoldIndex(snaps, txs, quotes, null, now) as number[];
  const took = performance.now() - started;
  // Reference: for every point, scan every sell (the old algorithm).
  const obs = priceObservations(txs, quotes, now);
  const est = (t: number) => {
    const list = obs.get("ACME")!;
    const first = must(list[0]);
    if (t <= first.t) return first.price;
    for (let i = 1; i < list.length; i += 1) {
      const a = must(list[i - 1]);
      const b = must(list[i]);
      if (t <= b.t) return a.price + ((b.price - a.price) * (t - a.t)) / (b.t - a.t || 1);
    }
    return must(list[list.length - 1]).price;
  };
  const values = snaps.map((s) => s.value + txs.filter((x) => x.type === "sell" && Date.parse(x.createdAt) <= Date.parse(s.t)).reduce((sum, x) => sum + (x.shares ?? 0) * est(Date.parse(s.t)) - x.amount, 0));
  let index = 100;
  const ref = [100];
  for (let i = 1; i < values.length; i += 1) {
    const prev = must(values[i - 1]);
    const growth = prev > 0 ? (must(values[i]) - must(snaps[i]).flow) / prev : 1;
    if (Number.isFinite(growth) && growth > 0) index *= growth;
    ref.push(index);
  }
  for (let i = 0; i < ref.length; i += 1) assert.ok(Math.abs(must(fast[i]) - must(ref[i])) < 1e-6, `point ${i}`);
  assert.ok(took < 30, `took ${took.toFixed(1)} ms`);
});

// ---- F38: a stock split doesn't look like a loss ------------------------------------------------------

/** Date the account's entries and positions Jan 2, 2026 (before the test split on Jun 1). */
function openedBefore(s: AppState): AppState {
  const at = "2026-01-02T15:00:00.000Z";
  return { ...s, holdings: s.holdings.map((h) => ({ ...h, createdAt: at, updatedAt: at })), transactions: s.transactions.map((t) => ({ ...t, createdAt: at })) };
}

test("F38: a 2-for-1 split turns 2 shares at $100 into 4 at $50 (same $200), once", async () => {
  // The position was opened before the split.
  const s = openedBefore(buy(account(1000), { symbol: "ACME", shares: 2, price: 100 }));
  const quotes: Quote[] = [{ symbol: "ACME", price: 50, changePercent: 0, previousClose: 50, source: "live" }];
  const splits = (await import("./splits").catch(() => null)) as typeof import("./splits") | null;
  const event = { symbol: "ACME", date: "2026-06-01T13:30:00.000Z", ratio: 2, label: "2-for-1" };
  const after = splits ? splits.applySplitEvents(s, [event]).state : s;
  const summary = summarizePortfolio(after, quotes);
  assert.equal(must(summary.holdings[0]).shares, 4);
  assert.equal(must(summary.holdings[0]).marketValue, 200);
  assert.equal(Math.round(summary.gain * 100) / 100, 0);
  assert.equal(after.cash, s.cash);
  // Applying the same split again (or on another device with the same history) changes nothing.
  assert.equal(splits?.applySplitEvents(after, [event]).applied.length, 0);
  // Shares bought after the split date aren't multiplied.
  const later = buy(after, { symbol: "ACME", shares: 1, price: 50 });
  assert.equal(splits?.applySplitEvents(later, [event]).applied.length, 0);
});

test("F38 end to end: a split entry syncs and the Worker replays it on another device", withWorker, async () => {
  const { token, uid } = await newAccount("f38@example.com");
  const phone = new MemStorage();
  const laptop = new MemStorage();
  const s = openedBefore(buy(account(1000), { symbol: "ACME", shares: 2, price: 100 }));
  await save(s, uid, token, phone);
  const rev = sync.knownRevision(uid);
  markLogged(laptop, uid, s);
  const { applySplitEvents } = await import("./splits");
  await tick();
  const split = applySplitEvents(s, [{ symbol: "ACME", date: "2026-06-01T13:30:00.000Z", ratio: 2, label: "2-for-1" }]).state;
  // Only the trade log gets it (the full save is delayed); the laptop saves an unrelated edit.
  queueNewRecords(phone, uid, split);
  await flushOutbox(uid, token, phone);
  adoptRevision(uid, rev);
  const laptopView = await saveOrAdopt(setProfileName(s, "Chris"), uid, token, laptop);
  assert.equal(laptopView.holdings[0]?.shares, 4);
});

// ---- F55: a quick check sees a trade that reached the log --------------------------------------------

test("F55 end to end: a device polling for updates is told about a trade that only reached the log", withWorker, async () => {
  const { token, uid } = await newAccount("f55@example.com");
  const phone = new MemStorage();
  const s = account(1000);
  await save(s, uid, token, phone);
  await fetchAccountState(uid, token); // the laptop loads the account
  assert.equal(await pollAccountState(uid, token), null, "nothing new yet");
  const traded = buy(s, { symbol: "ACME", shares: 1, price: 100 });
  queueNewRecords(phone, uid, traded);
  await flushOutbox(uid, token, phone); // the phone's full save is delayed
  const remote = await pollAccountState(uid, token);
  assert.ok(remote?.state?.holdings.some((h) => h.symbol === "ACME"), "the poll returns the trade");
});

// ---- F54: switching to another saved copy restores it --------------------------------------------------

test("F54 end to end: restoring an earlier point of the same history doesn't bring a later purchase back", withWorker, async () => {
  const { token, uid } = await newAccount("f54a@example.com");
  const phone = new MemStorage();
  const start = account(1000);
  await save(start, uid, token, phone);
  await tick();
  await save(buy(start, { symbol: "ACME", shares: 1, price: 100 }), uid, token, phone);
  await tick();
  const restored = { ...start, updatedAt: new Date().toISOString() };
  optional<(st: MemStorage, u: string, s: AppState, at: string) => void>(tradeLog, "queueRestore")?.(phone, uid, restored, restored.updatedAt);
  const shown = await saveOrAdopt(restored, uid, token, phone);
  assert.equal(shown.cash, 1000);
  resetRevision(uid);
  const final = (await fetchAccountState(uid, token)).state as AppState;
  assert.equal(final.cash, 1000);
  assert.equal(final.holdings.length, 0);
});

test("F54 end to end: switching back to the copy from before a fresh start is accepted", withWorker, async () => {
  const { token, uid } = await newAccount("f54b@example.com");
  const phone = new MemStorage();
  const old = buy(account(1000), { symbol: "ACME", shares: 1, price: 100 });
  await save(old, uid, token, phone);
  await tick();
  const fresh = startFresh(old, 5000);
  await save(fresh, uid, token, phone);
  await tick();
  const restored = { ...old, updatedAt: new Date().toISOString() };
  optional<(st: MemStorage, u: string, s: AppState, at: string) => void>(tradeLog, "queueRestore")?.(phone, uid, restored, restored.updatedAt);
  const shown = await saveOrAdopt(restored, uid, token, phone);
  assert.equal(shown.cash, 900);
  assert.ok(shown.holdings.some((h) => h.symbol === "ACME"));
});

// ---- F05: two devices saving at once are not both told "saved" --------------------------------------------

test("F05 (Worker): two saves from the same revision: the one overwritten is told, not confirmed", withWorker, async () => {
  const st = (await import(path.join(workerDir, "account-state.ts"))) as { saveState: (kv: unknown, uid: string, p: unknown, base: number, force: boolean, now: number) => Promise<{ ok: true } | { ok: false; conflict: { payload: { state: { profileName?: string } } } }> };
  const kvLike = new MemKV();
  const p = (name: string) => ({ schemaVersion: 6, updatedAt: new Date().toISOString(), state: { version: 6, profileName: name, updatedAt: new Date().toISOString() } });
  await st.saveState(kvLike, "u1", p("start"), 0, false, Date.now());
  // Both read revision 1 before either writes.
  const [a, b] = await Promise.all([st.saveState(kvLike, "u1", p("Alex"), 1, false, Date.now()), st.saveState(kvLike, "u1", p("Blair"), 1, false, Date.now())]);
  const saved = [a, b].filter((r) => r.ok).length;
  assert.equal(saved, 1, "only the write that stayed is confirmed");
  const loser = [a, b].find((r) => !r.ok);
  assert.ok(loser && !loser.ok && loser.conflict.payload.state.profileName, "the other device gets the stored copy back");
});

// ---- F07: same time stamp, different edits ---------------------------------------------------------------

test("F07: an edit stamped with the same time as the saved one isn't dropped from the device's waiting copy", () => {
  const uid = "u_f07";
  const store = new MemStorage();
  const a = setProfileName(account(1000), "Alex");
  const b = { ...setProfileName(a, "Blair"), updatedAt: a.updatedAt };
  writePending(store, uid, b);
  clearPendingIfSaved(store, uid, a);
  assert.ok(store.getItem(pendingKey(uid)), "Blair's edit still waits to be saved");
  clearPendingIfSaved(store, uid, b);
  assert.equal(store.getItem(pendingKey(uid)), null);
  const same = optional<(x: AppState, y: AppState) => boolean>(sync, "sameContent");
  assert.equal(same?.(a, b), false);
});

// ---- F06: signing in doesn't replace a saved profile name -------------------------------------------------

test("F06: a newer demo on the device keeps the account's saved name", () => {
  const cloud = setProfileName(createInitialState(), "Christian");
  const guest = { ...buy(createInitialState(), { symbol: "ACME", shares: 1, price: 100 }), updatedAt: new Date(Date.now() + 60_000).toISOString() };
  const d = decideInitialState({ cloud, pending: null, guest, fresh: createInitialState });
  assert.equal(d.state?.profileName, "Christian");
});

// ---- F10: chat-only changes reach other devices ------------------------------------------------------------

test("F10: a cleared or newer chat replaces an older one on the other device", async () => {
  const { coachHistoryKey, clearCoachHistory } = await import("./coach-history");
  const uid = "u_f10";
  const phone = new MemStorage();
  const laptop = new MemStorage();
  const key = coachHistoryKey(`cloud:${uid}`);
  laptop.setItem(key, JSON.stringify({ v: 1, updatedAt: 1, messages: [{ id: 1, role: "user", text: "old" }] }));
  phone.setItem(key, JSON.stringify({ v: 1, updatedAt: 1, messages: [{ id: 1, role: "user", text: "old" }] }));
  clearCoachHistory(phone, `cloud:${uid}`);
  const payload = sync.buildPayload(account(1000), uid, phone);
  sync.applyExtras(payload, uid, laptop);
  assert.deepEqual(JSON.parse(laptop.getItem(key) ?? "{}").messages, [], "the clear reached the laptop");
  // The store adopts a copy whose portfolio is unchanged but whose chat changed.
  assert.match(readFileSync(path.join(__dirname, "store.tsx"), "utf8"), /else if \(sameContent\(remote\.state, current\)\)/);
});

// ---- F08 / F09: retries and the unreadable-data backup -------------------------------------------------------

test("F08: a failed save retries on a timer while online, and a save that can't fit isn't re-sent", () => {
  const src = readFileSync(path.join(__dirname, "store.tsx"), "utf8");
  const offline = src.slice(src.indexOf("if (isNetworkError(error) || !online()) {\n          setSync({ status: \"offline\" });"));
  assert.match(offline.slice(0, 600), /sentiaTimers\.push\(setTimeout\(retry, nextRetryDelay\(\)\)\)/);
  assert.match(src, /error\.status === 413 \|\| error\.status === 400 \|\| error\.status === 422\)\) return;/);
});

test("F09: unreadable data that couldn't be backed up is left untouched and the message says so", () => {
  const src = readFileSync(path.join(__dirname, "store.tsx"), "utf8");
  // recoverSavedState (storage.ts) reports "blocked" when the backup copy couldn't be made; its behaviour is
  // tested in mobile-upgrade-dec23.test.ts.
  assert.match(src, /guestWritesBlocked = outcome === "blocked";/);
  assert.match(src, /if \(guestWritesBlocked\) return;/);
  assert.match(src, /won't save changes made now/);
});

// ---- F04 / F40 / F27: save size, exit saves, repeated uploads ------------------------------------------------

function heavyAccount(notes: number, text: string): AppState {
  let s = account(10_000_000);
  const orders: AppState["orders"] = [];
  const at = new Date().toISOString();
  for (let i = 0; i < 200; i += 1) {
    orders.push({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, symbol: "ACME", side: "buy", type: "limit", shares: 1, triggerPrice: 10, status: "open", createdAt: at, updatedAt: at, plan: { why: "x".repeat(300), exit: "y".repeat(300), risk: 5 } });
  }
  for (let i = 0; i < 1000; i += 1) s = deposit(s, 1, text.slice(0, 200));
  const theses = Array.from({ length: notes }, (_, i) => ({ id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`, symbol: "ACME", title: "t".repeat(100), rationale: text.repeat(Math.ceil(4000 / text.length)).slice(0, 4000), risks: text.repeat(Math.ceil(2000 / text.length)).slice(0, 2000), conviction: 3, createdAt: at, updatedAt: at }));
  return { ...s, orders, theses };
}

test("F04: a save is measured in bytes and fitted under the limit without touching notes or P/L", () => {
  // Multilingual notes: 3 bytes per character.
  const s = heavyAccount(60, "日本語のメモ");
  const payload = sync.buildPayload(s, "u_f04", new MemStorage());
  const text = JSON.stringify(payload);
  assert.ok(sync.utf8Bytes(text) > text.length, "bytes, not characters");
  const fit = sync.fitPayload(payload);
  assert.ok(fit.bytes <= sync.ACCOUNT_SAVE_BUDGET_BYTES || fit.bytes > sync.ACCOUNT_STATE_MAX_BYTES - 2000, "either fits or is refused up front");
  assert.equal(fit.payload.state.theses.length, 60, "notes are never trimmed");
  assert.equal(realizedPnl(fit.payload.state), realizedPnl(s));
  const english = sync.fitPayload(sync.buildPayload(heavyAccount(40, "A long investment note. "), "u_f04", new MemStorage()));
  assert.ok(english.bytes <= sync.ACCOUNT_SAVE_BUDGET_BYTES, `fits: ${english.bytes}`);
});

test("F40 end to end: a 1,000-deposit account saves compressed, small enough for a save on exit", withWorker, async () => {
  const { token, uid } = await newAccount("f40@example.com");
  let s = account(1000);
  for (let i = 0; i < 1000; i += 1) s = deposit(s, 1);
  const phone = new MemStorage();
  queueNewRecords(phone, uid, s);
  await flushOutbox(uid, token, phone);
  calls = [];
  await saveAccountState(s, uid, token, phone, { keepalive: true });
  const post = calls.find((c) => c.path === "POST /account/state");
  assert.ok(post, "saved");
  assert.ok(post.bytes < sync.KEEPALIVE_MAX_BYTES, `sent ${post.bytes} bytes`);
  assert.equal(post.keepalive, true);
  resetRevision(uid);
  assert.equal((await fetchAccountState(uid, token)).state?.transactions.length, 1000);
});

test("F27 end to end: saving the same copy again doesn't upload it again", withWorker, async () => {
  const { token, uid } = await newAccount("f27@example.com");
  const phone = new MemStorage();
  const s = account(1000);
  await saveAccountState(s, uid, token, phone);
  calls = [];
  await saveAccountState(s, uid, token, phone);
  assert.equal(calls.filter((c) => c.path === "POST /account/state").length, 0);
});

// ---- F29: one set of rules on both sides ------------------------------------------------------------------

test("F29: the app and the Worker share the ledger rules, the save limit and the entry types", withWorker, async () => {
  const core = (await import(path.join(workerDir, "ledger-core.ts"))) as { applySell: unknown };
  // One file compiled into both builds, not a copy.
  assert.match(readFileSync(path.join(__dirname, "ledger.ts"), "utf8"), /export \* from "\.\.\/\.\.\/worker\/src\/ledger-core";/);
  assert.equal(typeof core.applySell, "function");
  const st = (await import(path.join(workerDir, "account-state.ts"))) as { STATE_MAX_BYTES: number };
  assert.equal(st.STATE_MAX_BYTES, sync.ACCOUNT_STATE_MAX_BYTES);
  const { TRANSACTION_TYPES } = await import("./types");
  const tl = (await import(path.join(workerDir, "trade-log.ts"))) as WorkerTradeLog;
  for (const type of TRANSACTION_TYPES) {
    const extra = type === "buy" || type === "sell" || type === "split" ? { symbol: "ACME", shares: 1, ratio: 2 } : {};
    assert.ok(tl.cleanTx({ id: "a1", type, amount: 0, cashAfter: 0, createdAt: new Date().toISOString(), ...extra }), `Worker accepts ${type}`);
  }
});

// ---- F42: the practice report builds its book once ----------------------------------------------------------

test("F42: panic-sell detection matches the per-sale rebuild and doesn't repeat it", async () => {
  const tm = await import("./time-machine");
  const scenario = must(tm.listScenarios()[0]);
  const data = tm.getScenario(scenario.id)!;
  const sym = tm.scenarioSymbols(data).find((x) => x !== "SPY") ?? "SPY";
  const trades: ReplaySession["trades"] = [];
  for (let d = 0; d < Math.min(240, data.dates.length - 1); d += 1) trades.push({ day: d, side: d % 2 ? "sell" : "buy", symbol: sym, shares: 1 });
  const session: ReplaySession = { id: "00000000-0000-4000-8000-000000000001", scenarioId: scenario.id, startCash: 100_000, dayIndex: data.dates.length - 1, trades, startedAt: new Date().toISOString() };
  const card = tm.reportCard(session, data);
  assert.equal(card.trades, trades.length);
  const panicSells = optional<typeof tm.panicSells>(tm, "panicSells");
  assert.ok(panicSells, "one-pass panic-sell check exists");
  // Same answer as rebuilding the book from the first trade for every sale (the old way).
  const dd = data.dates.map(() => tm.CRASH_DRAWDOWN_PCT + 1);
  const naive = trades.filter((t) => {
    if (t.side !== "sell") return false;
    const pos = tm.replayBook(session, data, t.day - 1).positions.find((p) => p.symbol === t.symbol);
    return pos !== undefined && (tm.closeOn(data, t.symbol, t.day) ?? 0) < pos.avgCost;
  });
  assert.deepEqual(panicSells(session, data, dd), naive);
});
