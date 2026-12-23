// Dec 23, 2026 (second pass): assessment findings F05, F27, F28, F29, tested from the app's side.
//   F05 per-account save lock: the app talks to the real Worker with its AccountVault Durable Object.
//   F27 section saves: after a whole save, a change sends only the sections that changed.
//   F28 failure isolation: a failing feature section or side effect never blocks trading or saving.
//   F29 one set of limits: the app's forms, its saved-data rules and the Worker read the same file.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as sync from "./account-sync";
import { fetchAccountState, fetchBackup, resetRevision, resetSectionSaves, saveAccountState } from "./account-sync";
import { addAlert, toggleWatch } from "./alerts";
import { placeOrder } from "./orders";
import { buy, createInitialState, deposit, saveProfile, sell, setProfileName, startFresh } from "./storage";
import { commitState, keepUnchanged, resetIsolation, runIsolated, setFeatureErrorReporter, TRADING_SECTIONS } from "./state-commit";
import { AppStateSchema, type AppState } from "./types";
import { isTradableSymbol, isValidSymbol, LIMITS, QUOTABLE_SYMBOL_RE } from "./validation";
import { isQuotableSymbol, MAX_LIVE_SYMBOLS } from "./live-quotes";
import { AI_QUESTION_MAX } from "./ai-coach";
import { FEEDBACK_MAX } from "./feedback";
import { workerTestGate } from "./worker-test-gate";

// ---- the Worker in-process, with the AccountVault Durable Object --------------------------------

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
    await new Promise((r) => setTimeout(r, 1));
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

/** Durable Object storage: the calls AccountVault makes. */
class MemDOStorage {
  map = new Map<string, unknown>();
  async get(k: string | string[]) {
    if (Array.isArray(k)) return new Map(k.filter((x) => this.map.has(x)).map((x) => [x, structuredClone(this.map.get(x))]));
    return structuredClone(this.map.get(k));
  }
  async put(k: string | Record<string, unknown>, v?: unknown) {
    if (typeof k === "string") this.map.set(k, structuredClone(v));
    else for (const [key, val] of Object.entries(k)) this.map.set(key, structuredClone(val));
  }
  async delete(keys: string[]) {
    let n = 0;
    for (const key of keys) if (this.map.delete(key)) n += 1;
    return n;
  }
  async deleteAll() {
    this.map.clear();
  }
}

type VaultCtor = new (ctx: { storage: MemDOStorage }, env: Record<string, unknown>) => { fetch(r: Request): Promise<Response> };

let kv: MemKV;
let env: Record<string, unknown>;
let handle: Handle;
let lastCode = "";
let sent: { path: string; body: string; bytes: number }[] = [];
/** Answer patches like a Worker from before Dec 23, 2026 (400 "Invalid save data."). */
let oldWorker = false;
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
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(async () => {
  resetSectionSaves();
  resetIsolation();
  oldWorker = false;
  if (!workerDeps) return;
  ({ handle } = (await import(path.join(workerDir, "index.ts"))) as { handle: Handle });
  const accounts = (await import(path.join(workerDir, "accounts.ts"))) as { resetAccountLimiters: () => void };
  accounts.resetAccountLimiters();
  const { AccountVault } = (await import(path.join(workerDir, "account-vault.ts"))) as { AccountVault: VaultCtor };
  kv = new MemKV();
  env = { SENTIA_KV: kv, RESEND_API_KEY: "re_test", ALLOWED_ORIGINS: "https://sentiacoach.com" };
  const vaults = new Map<string, InstanceType<VaultCtor>>();
  const vaultEnv = env;
  env.ACCOUNT_VAULT = {
    idFromName: (n: string) => n,
    get: (id: unknown) => {
      const name = String(id);
      if (!vaults.has(name)) vaults.set(name, new AccountVault({ storage: new MemDOStorage() }, vaultEnv));
      const v = vaults.get(name)!;
      return { fetch: (input: string, init?: RequestInit) => v.fetch(new Request(input, init)) };
    },
  };
  sent = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // Large whole saves go gzip-compressed (a Uint8Array body): recorded as such, with their size.
    const raw = typeof init?.body === "string" ? init.body : init?.body instanceof Uint8Array ? JSON.stringify({ payload: "gzip" }) : "";
    const bytes = typeof init?.body === "string" ? Buffer.byteLength(init.body) : init?.body instanceof Uint8Array ? init.body.byteLength : 0;
    sent.push({ path: `${init?.method ?? "GET"} ${new URL(url).pathname}`, body: raw, bytes });
    if (oldWorker && raw.includes('"patch"')) return new Response(JSON.stringify({ error: "Invalid save data." }), { status: 400 });
    const headers = new Headers(init?.headers);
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
  const s = (await api("/auth/verify", { email, code: lastCode })).body;
  const uid = (s.account as { id: string }).id;
  resetRevision(uid);
  return { token: s.token as string, uid };
}

const tick = () => new Promise((r) => setTimeout(r, 3));
const statePosts = () => sent.filter((c) => c.path === "POST /account/state");
const lastStatePost = () => JSON.parse(statePosts().at(-1)!.body) as Record<string, unknown>;

function account(cash = 1000): AppState {
  return startFresh(saveProfile(createInitialState(), { name: "Christian" }), cash);
}

/** An account with a lot of writing in it (the assessment's text-heavy case). */
function bigAccount(): AppState {
  const s = account(50_000);
  const at = s.updatedAt;
  const theses = Array.from({ length: 40 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    symbol: "AAPL",
    title: `Thesis ${i}`,
    rationale: "Durable compounder with pricing power and a long runway. ".repeat(60).slice(0, LIMITS.rationaleMax),
    risks: "Valuation, regulation. ".repeat(40).slice(0, LIMITS.risksMax),
    conviction: 3,
    createdAt: at,
    updatedAt: at,
  }));
  const parsed = AppStateSchema.safeParse({ ...s, theses });
  assert.ok(parsed.success);
  return parsed.data;
}

const serverCopy = async (uid: string, token: string) => {
  resetRevision(uid);
  return (await fetchAccountState(uid, token)).state as AppState;
};
const sameData = (a: AppState, b: AppState) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));

// ---- F27 -------------------------------------------------------------------------------------------

test("F27: after one whole save, a small change uploads only the changed sections (a tiny fraction of the account)", withWorker, async () => {
  const { token, uid } = await newAccount("f27a@example.com");
  const store = new MemStorage();
  const s0 = bigAccount();
  await saveAccountState(s0, uid, token, store);
  const fullBytes = Buffer.byteLength(JSON.stringify({ schemaVersion: s0.version, updatedAt: s0.updatedAt, state: s0 }));
  const wireBytes = statePosts()[0]!.bytes;
  assert.ok("payload" in lastStatePost());
  await tick();
  const s1 = setProfileName(s0, "Chris");
  await saveAccountState(s1, uid, token, store);
  const body = lastStatePost();
  assert.ok("patch" in body, "second save is a patch");
  const patch = body.patch as { set: Record<string, unknown> };
  assert.deepEqual(Object.keys(patch.set).sort(), ["profileName", "updatedAt"]);
  const patchBytes = statePosts().at(-1)!.bytes;
  assert.ok(patchBytes * 100 < fullBytes, `patch ${patchBytes} B vs whole ${fullBytes} B`);
  assert.ok(patchBytes < wireBytes, `patch ${patchBytes} B vs compressed whole ${wireBytes} B`);
  // The server's copy is exactly the app's state.
  sameData(await serverCopy(uid, token), s1);
});

test("F27: trades, deposits and removed sections sync exactly through patches; an unchanged copy isn't sent at all", withWorker, async () => {
  const { token, uid } = await newAccount("f27b@example.com");
  const store = new MemStorage();
  let s = account(1000);
  await saveAccountState(s, uid, token, store);
  for (const step of [(x: AppState) => buy(x, { symbol: "AAPL", shares: 2, price: 100 }), (x: AppState) => deposit(x, 50), (x: AppState) => sell(x, { symbol: "AAPL", shares: 1, price: 110 })]) {
    await tick();
    s = step(s);
    await saveAccountState(s, uid, token, store);
    assert.ok("patch" in lastStatePost());
  }
  const posts = statePosts().length;
  await saveAccountState(s, uid, token, store);
  assert.equal(statePosts().length, posts, "nothing new, nothing sent");
  // A section that disappears is removed on the server too.
  await tick();
  const withoutReplay = { ...s, replay: null, updatedAt: new Date(Date.parse(s.updatedAt) + 1000).toISOString() };
  await saveAccountState(withoutReplay, uid, token, store);
  sameData(await serverCopy(uid, token), withoutReplay);
});

test("F27: the coach chat (extras) goes up only when it changed, and arrives intact", withWorker, async () => {
  const { token, uid } = await newAccount("f27c@example.com");
  const store = new MemStorage();
  const s0 = account(1000);
  await saveAccountState(s0, uid, token, store);
  await tick();
  const key = (await import("./coach-history")).coachHistoryKey(`cloud:${uid}`);
  store.setItem(key, JSON.stringify({ v: 1, updatedAt: Date.now(), messages: [{ role: "user", text: "hi" }] }));
  const s1 = setProfileName(s0, "C");
  await saveAccountState(s1, uid, token, store);
  const patch = lastStatePost().patch as { extras?: { coachHistory?: { messages: unknown[] } } };
  assert.equal(patch.extras?.coachHistory?.messages.length, 1);
  await tick();
  await saveAccountState(setProfileName(s1, "D"), uid, token, store);
  assert.equal((lastStatePost().patch as { extras?: unknown }).extras, undefined, "chat unchanged: not re-sent");
  resetRevision(uid);
  const copy = await fetchAccountState(uid, token);
  assert.equal(((copy.payload as { extras: { coachHistory: { messages: unknown[] } } }).extras.coachHistory.messages).length, 1);
});

test("F27 fallback: an older Worker that refuses patches gets whole saves (and keeps getting them this session)", withWorker, async () => {
  const { token, uid } = await newAccount("f27d@example.com");
  const store = new MemStorage();
  const s0 = account(1000);
  await saveAccountState(s0, uid, token, store);
  oldWorker = true;
  await tick();
  const s1 = setProfileName(s0, "Old worker");
  await saveAccountState(s1, uid, token, store);
  assert.ok("payload" in lastStatePost(), "fell back to a whole save");
  await tick();
  const s2 = setProfileName(s1, "Still whole");
  await saveAccountState(s2, uid, token, store);
  assert.ok("payload" in lastStatePost());
  sameData(await serverCopy(uid, token), s2);
});

test("F27 fallback: another device's save makes the patch conflict; the whole-save path keeps both changes safe", withWorker, async () => {
  const { token, uid } = await newAccount("f27e@example.com");
  const store = new MemStorage();
  const s0 = account(1000);
  await saveAccountState(s0, uid, token, store);
  const rev = sync.knownRevision(uid);
  // Another device saves a newer copy on top.
  await tick();
  const other = setProfileName(s0, "Other device");
  const o = await api("/account/state", { payload: { schemaVersion: other.version, updatedAt: other.updatedAt, state: JSON.parse(JSON.stringify(other)) }, baseRevision: rev }, token);
  assert.equal(o.status, 200);
  await tick();
  const mine = setProfileName(s0, "This device");
  await saveAccountState(mine, uid, token, store);
  // This device's copy was newer, so it's saved, and the other device's copy is in the backup slot.
  assert.equal((await serverCopy(uid, token)).profileName, "This device");
  assert.equal((await fetchBackup(token)).state?.profileName, "Other device");
});

test("F27 fallback: a copy that drifted from what the device sent (length check) is replaced by a whole save, never patched wrongly", withWorker, async () => {
  const { token, uid } = await newAccount("f27f@example.com");
  const store = new MemStorage();
  delete env.ACCOUNT_VAULT; // KV-only path, so the stored copy can be altered directly
  const s0 = account(1000);
  await saveAccountState(s0, uid, token, store);
  const key = `acct:state:${uid}`;
  const rec = JSON.parse(kv.store.get(key)!);
  rec.payload.state.watchlist = ["ZZZZ"];
  kv.store.set(key, JSON.stringify(rec));
  await tick();
  const s1 = setProfileName(s0, "After drift");
  await saveAccountState(s1, uid, token, store);
  const kinds = statePosts().slice(-2).map((c) => ("patch" in JSON.parse(c.body) ? "patch" : "whole"));
  assert.deepEqual(kinds, ["patch", "whole"]);
  sameData(await serverCopy(uid, token), s1);
});

// ---- F05 (app + Worker with the vault) ------------------------------------------------------------

test("F05 end to end: two devices saving at the same moment are never both confirmed, and no confirmed edit is lost", withWorker, async () => {
  const { token, uid } = await newAccount("f05@example.com");
  const store = new MemStorage();
  const s0 = account(1000);
  await saveAccountState(s0, uid, token, store);
  const rev = sync.knownRevision(uid);
  await tick();
  const other = setProfileName(s0, "Laptop");
  await tick();
  const mine = setProfileName(s0, "Phone");
  const [laptop] = await Promise.all([
    api("/account/state", { payload: { schemaVersion: other.version, updatedAt: other.updatedAt, state: JSON.parse(JSON.stringify(other)) }, baseRevision: rev }, token),
    saveAccountState(mine, uid, token, store).catch((e: unknown) => e),
  ]);
  const current = await serverCopy(uid, token);
  const backup = (await fetchBackup(token)).state;
  const names = [current.profileName, backup?.profileName];
  // The phone's edit is the newer one; the laptop's confirmed edit survives in the backup slot if it was replaced.
  assert.equal(current.profileName, "Phone");
  if (laptop.status === 200) assert.ok(names.includes("Laptop"), `laptop's confirmed edit kept: ${names.join(", ")}`);
});

// ---- F28 -------------------------------------------------------------------------------------------

const validate = (s: unknown) => AppStateSchema.safeParse(s) as ReturnType<Parameters<typeof commitState>[2]>;

test("F28: a trade goes through even if a challenge section it doesn't own is broken; the broken section keeps its last good value", () => {
  const prev = account(1000);
  const traded = buy(prev, { symbol: "AAPL", shares: 1, price: 100 });
  const broken = { ...traded, badges: [{ id: 42 }] } as unknown as AppState;
  const strict = commitState(prev, broken, validate);
  assert.equal(strict.ok, false, "the old rule (validate everything) refuses the trade");
  const isolated = commitState(prev, broken, validate, TRADING_SECTIONS);
  assert.ok(isolated.ok);
  if (!isolated.ok) return;
  assert.deepEqual(isolated.dropped, ["badges"]);
  assert.equal(isolated.state.badges, prev.badges);
  assert.equal(isolated.state.holdings.length, 1);
  assert.equal(isolated.state.cash, 900);
});

test("F28: an action is still refused when what it owns, or the money, is invalid", () => {
  const prev = account(1000);
  const badCash = { ...prev, cash: -5 } as AppState;
  assert.equal(commitState(prev, badCash, validate, TRADING_SECTIONS).ok, false);
  const tooManyAlerts = { ...prev, alerts: Array.from({ length: LIMITS.maxAlerts + 1 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, symbol: "AAPL", direction: "above", price: 1, status: "active", createdAt: prev.updatedAt })) } as unknown as AppState;
  assert.equal(commitState(prev, tooManyAlerts, validate, ["alerts"]).ok, false);
});

test("F28: sections an action didn't touch keep their identity (so saves and screens skip them)", () => {
  const prev = account(1000);
  const next = deposit(prev, 10);
  const r = commitState(prev, next, validate, TRADING_SECTIONS);
  assert.ok(r.ok);
  if (!r.ok) return;
  for (const k of ["theses", "profile", "settings", "watchlist", "badges"] as const) assert.equal(r.state[k], prev[k], k);
  assert.notEqual(r.state.transactions, prev.transactions);
  assert.equal(keepUnchanged(null, next, next), next);
});

test("F28: a failing side effect (dip tracking, toasts, trade-log queue) is skipped and reported once, never thrown", () => {
  const seen: string[] = [];
  setFeatureErrorReporter((f) => seen.push(f));
  const out = runIsolated("dip-watch", () => {
    throw new Error("boom");
  }, "fallback");
  assert.equal(out, "fallback");
  runIsolated("dip-watch", () => {
    throw new Error("again");
  }, undefined);
  assert.equal(runIsolated("ok", () => 7, 0), 7);
  assert.deepEqual(seen, ["dip-watch"]);
  setFeatureErrorReporter(() => {
    throw new Error("reporter broke");
  });
  assert.equal(runIsolated("other", () => { throw new Error("x"); }, 1), 1);
});

test("F28: the store runs feature side effects through the isolation helpers", () => {
  const store = readFileSync(path.resolve(__dirname, "store.tsx"), "utf8");
  for (const feature of ["dip-watch", "order-alert-toasts", "celebrations", "trade-log"]) assert.ok(store.includes(`runIsolated("${feature}"`), feature);
  assert.ok(/mutations\.buy\([^)]*\)[^,]*, TRADING_SECTIONS\)/.test(store));
});

// ---- F29 -------------------------------------------------------------------------------------------

test("F29: tickers the price service rejects can't start a position, an order, an alert or a watchlist entry", () => {
  const s = account(1000);
  for (const bad of ["ABCDEFGH", "TOOLONGNAME", "AB.CDE"]) {
    assert.ok(isValidSymbol(bad), `${bad} is a valid saved ticker`);
    assert.equal(isTradableSymbol(bad), false, bad);
    assert.throws(() => buy(s, { symbol: bad, shares: 1, price: 1 }), /Prices aren't available/);
    assert.throws(() => placeOrder(s, { symbol: bad, side: "buy", type: "limit", shares: 1, triggerPrice: 1 }), /Prices aren't available/);
    assert.throws(() => addAlert(s, { symbol: bad, direction: "above", price: 1 }), /Prices aren't available/);
    assert.throws(() => toggleWatch(s, bad), /Prices aren't available/);
  }
  for (const good of ["AAPL", "BRK.B", "BF-B", "SPY"]) assert.ok(isTradableSymbol(good), good);
  // An older holding with a long ticker can still be sold or added to.
  const legacy = AppStateSchema.parse({ ...s, holdings: [{ id: "00000000-0000-4000-8000-000000000001", symbol: "OLDTICKER", name: "Old", shares: 2, avgCost: 10, costBasis: 20, createdAt: s.updatedAt, updatedAt: s.updatedAt }] });
  assert.equal(sell(legacy, { symbol: "OLDTICKER", shares: 1, price: 10 }).holdings[0]?.shares, 1);
  assert.equal(buy(legacy, { symbol: "OLDTICKER", shares: 1, price: 10 }).holdings[0]?.shares, 3);
});

test("F29: the app and the Worker read the same limits and ticker rules", withWorker, async () => {
  const shared = (await import(path.join(workerDir, "limits.ts"))) as { LIMITS: typeof LIMITS; QUOTABLE_SYMBOL_RE: RegExp };
  // (Loaded here by file path, so the test runner gives it its own module instance: compare values.)
  assert.deepEqual(shared.LIMITS, LIMITS);
  assert.equal(shared.QUOTABLE_SYMBOL_RE.source, QUOTABLE_SYMBOL_RE.source);
  const quote = (await import(path.join(workerDir, "quote.ts"))) as { parseSymbols: (raw: string | null, env: unknown) => { symbols?: string[] } };
  const sample = ["AAPL", "BRK.B", "ABCDEFGH", "BF-B", "X1", "TOOLONGNAME"];
  const accepted = new Set(quote.parseSymbols(sample.join(","), {}).symbols ?? []);
  for (const s of sample) assert.equal(accepted.has(s), isQuotableSymbol(s), s);
  const push = (await import(path.join(workerDir, "push.ts"))) as { MAX_ALERTS: number };
  assert.equal(push.MAX_ALERTS, LIMITS.maxAlerts);
  const coach = (await import(path.join(workerDir, "coach.ts"))) as { QUESTION_MAX: number };
  assert.equal(coach.QUESTION_MAX, AI_QUESTION_MAX);
  const feedback = (await import(path.join(workerDir, "feedback.ts"))) as { MESSAGE_MAX: number };
  assert.equal(feedback.MESSAGE_MAX, FEEDBACK_MAX);
  const tl = (await import(path.join(workerDir, "trade-log.ts"))) as { cleanTx: (raw: unknown) => unknown };
  const tx = (symbol: string) => ({ id: "t1", type: "buy", symbol, shares: 1, price: 1, amount: 1, cashAfter: 1, createdAt: new Date().toISOString() });
  assert.ok(tl.cleanTx(tx("A".repeat(LIMITS.symbolMax))));
  assert.equal(tl.cleanTx(tx("A".repeat(LIMITS.symbolMax + 1))), null);
  assert.equal(MAX_LIVE_SYMBOLS, LIMITS.maxLiveSymbols);
});

test("F29: the saved-data rules use the shared limits (one more character than the limit is refused)", () => {
  const s = account(1000);
  assert.ok(AppStateSchema.safeParse({ ...s, profileName: "x".repeat(LIMITS.profileNameMax) }).success);
  assert.equal(AppStateSchema.safeParse({ ...s, profileName: "x".repeat(LIMITS.profileNameMax + 1) }).success, false);
});

test("F29: no form hard-codes a text limit; every maxLength reads the shared limits", () => {
  const dir = path.resolve(__dirname, "..", "components");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.name.endsWith(".tsx")) files.push(path.join(d, e.name));
    }
  };
  walk(dir);
  // Allowed literals: input slack on the league-code box (6 + separators) and the 6-digit email-code box.
  const allowed = new Set(["leagues-view.tsx:8", "sentia-verify.tsx:11"]);
  const offenders: string[] = [];
  for (const f of files) {
    for (const m of readFileSync(f, "utf8").matchAll(/maxLength=\{(\d+)\}/g)) {
      const id = `${path.basename(f)}:${m[1]}`;
      if (!allowed.has(id)) offenders.push(id);
    }
  }
  assert.deepEqual(offenders, []);
});
