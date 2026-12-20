// Dec 20, 2026 upgrade: trade-by-trade server saving + daily backups ("no bad sync can ever wipe
// an account again"). These run the app's sync code against the real Worker code in-process.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync } from "node:fs";
import { RemoteNewerError, resetRevision, saveAccountState, fetchAccountState, accountDeviceKeys } from "./account-sync";
import { buy, createInitialState, saveProfile, startFresh } from "./storage";
import { anchorOf, flushOutbox, markLogged, outboxKey, queueNewRecords, queueReset, readOutbox, recordsOf, resetTradeLogCache, tradeLogDeviceKeys } from "./trade-log";
import type { AppState } from "./types";

// ---- the Worker, in-process ---------------------------------------------------------------------

type Handle = (req: Request, env: Record<string, unknown>, ctx: unknown, f: typeof fetch, now: number) => Promise<Response>;
const workerDir = path.resolve(__dirname, "..", "..", "worker", "src");
// The full Worker needs worker/ dependencies (passkeys); CI installs only the app's. There the
// end-to-end tests are skipped; the Worker's own suite (worker/test) covers the server side.
const workerDeps = existsSync(path.resolve(workerDir, "..", "node_modules", "@simplewebauthn", "server"));
const withWorker = workerDeps ? {} : { skip: "worker/ dependencies not installed (cd worker && npm ci)" };

class MemKV {
  store = new Map<string, string>();
  writes = 0;
  async get(key: string, type?: string) {
    const v = this.store.get(key);
    if (v === undefined) return null;
    return type === "json" ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.writes += 1;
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
let online = true;
let lastCode = "";
let calls: string[] = [];
const realFetch = globalThis.fetch;

/** Outbound fetch from the Worker (only Resend: capture the verification code). */
const workerFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
  lastCode = body.text?.match(/Your code: (\d{6})/)?.[1] ?? lastCode;
  void input;
  return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
}) as typeof fetch;

async function api(p: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: "https://sentiacoach.com", "CF-Connecting-IP": "203.0.113.7" };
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
  online = true;
  calls = [];
  resetTradeLogCache();
  // The app's fetch goes to the in-process Worker.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!online) throw new TypeError("Failed to fetch");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    const headers = new Headers(init?.headers);
    headers.set("Origin", "https://sentiacoach.com");
    headers.set("CF-Connecting-IP", "203.0.113.8");
    return handle(new Request(url, { method: init?.method, headers, body: init?.body }), env, { waitUntil() {} }, workerFetch, Date.now());
  }) as typeof fetch;
});

test.after(() => {
  globalThis.fetch = realFetch;
});

async function newAccount(email: string) {
  await api("/auth/signup", { email, password: "a long passphrase" });
  const s = await api("/auth/verify", { email, code: lastCode });
  const token = s.token as string;
  const uid = ((s.account as { id: string }).id) as string;
  resetRevision(uid);
  return { token, uid };
}

/** An account the user set up and traded in. */
function traded(): AppState {
  let s = saveProfile(createInitialState(), { name: "Christian" });
  s = startFresh(s, 47_000);
  s = buy(s, { symbol: "MSFT", shares: 17, price: 452.15 });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 337.76 });
  return s;
}

/** One save the way the store does it: queue the new records, send them, then the copy. */
async function save(state: AppState, uid: string, token: string, storage: MemStorage) {
  queueNewRecords(storage, uid, state);
  await flushOutbox(uid, token, storage);
  await saveAccountState(state, uid, token, storage);
}

// ---- tests ------------------------------------------------------------------------------------------

test("each trade is queued once as its own record; what came from the account isn't resent", () => {
  const storage = new MemStorage();
  const s = traded();
  assert.equal(queueNewRecords(storage, "u1", s), recordsOf(s).length);
  assert.equal(queueNewRecords(storage, "u1", s), 0);
  const next = buy(s, { symbol: "SPY", shares: 3, price: 600 });
  assert.equal(queueNewRecords(storage, "u1", next), 1);
  const other = new MemStorage();
  markLogged(other, "u2", next);
  assert.equal(queueNewRecords(other, "u2", next), 0);
  for (const key of tradeLogDeviceKeys("u1")) assert.ok(accountDeviceKeys("u1").includes(key), "sign-out clears the outbox too");
});

test("anchorOf matches the Worker's (reset records must name the same history)", async () => {
  const w = (await import(path.join(workerDir, "trade-log.ts"))) as { anchorOf: (s: unknown) => string };
  for (const s of [createInitialState(), traded(), { ...traded(), transactions: traded().transactions.slice(2) }, { ...createInitialState(), transactions: [] }]) {
    assert.equal(anchorOf(s), w.anchorOf(JSON.parse(JSON.stringify(s))));
  }
});

test("trade → sign out → fresh browser sign-in: trades are there", withWorker, async () => {
  const { token, uid } = await newAccount("a@example.com");
  const phone = new MemStorage();
  const s = traded();
  await save(s, uid, token, phone);
  const withSpy = buy(s, { symbol: "SPY", shares: 3, price: 600 });
  await save(withSpy, uid, token, phone);
  assert.ok(calls.includes("POST /account/log"), "trades went to the log");
  // Fresh browser: nothing on the device.
  resetRevision(uid);
  const remote = await fetchAccountState(uid, token);
  assert.deepEqual(remote.state?.holdings.map((h) => h.symbol).sort(), ["AAPL", "MSFT", "SPY"]);
});

test("REGRESSION: the old overwrite (a newer demo force-saved on sign-in) can't wipe trades", withWorker, async () => {
  const { token, uid } = await newAccount("b@example.com");
  const phone = new MemStorage();
  await save(traded(), uid, token, phone);
  // A device running the old logic pushes its newer demo with force (exactly what happened Dec 18/19).
  const demo = { ...saveProfile(createInitialState(), { name: "Christian" }), updatedAt: new Date(Date.now() + 60_000).toISOString() };
  const res = await api("/account/state", { payload: { schemaVersion: demo.version, updatedAt: demo.updatedAt, state: demo }, baseRevision: 0, force: true }, token);
  assert.equal(res.protected, true);
  // And the new app on that device: told to show the account instead.
  resetRevision(uid);
  await assert.rejects(saveAccountState(demo, uid, token, new MemStorage()), (e: unknown) => e instanceof RemoteNewerError && e.reason === "protected" && e.remote.holdings.some((h) => h.symbol === "MSFT"));
  const remote = await fetchAccountState(uid, token);
  assert.deepEqual(remote.state?.holdings.map((h) => h.symbol).sort(), ["AAPL", "MSFT"]);
  assert.ok(!remote.state?.holdings.some((h) => h.symbol === "VTI"));
});

test("offline trade: queued on the device, sent when back online, and a stale copy elsewhere gets it merged", withWorker, async () => {
  const { token, uid } = await newAccount("c@example.com");
  const phone = new MemStorage();
  const s = traded();
  await save(s, uid, token, phone);
  const laptopCopy = s; // laptop has the account as of now
  online = false;
  const offline = buy(s, { symbol: "NVDA", shares: 5, price: 180 });
  queueNewRecords(phone, uid, offline);
  await assert.rejects(flushOutbox(uid, token, phone));
  assert.equal(readOutbox(phone, uid).length, 1, "the trade waits in the outbox");
  online = true;
  assert.equal(await flushOutbox(uid, token, phone), 1);
  assert.equal(phone.getItem(outboxKey(uid)), null);
  // The phone's snapshot save never happened; the laptop saves its older copy with a change.
  const laptop = new MemStorage();
  markLogged(laptop, uid, laptopCopy);
  const laptopEdit = { ...laptopCopy, watchlist: ["QQQ"], updatedAt: new Date(Date.now() + 5_000).toISOString() };
  await assert.rejects(save(laptopEdit, uid, token, laptop), (e: unknown) => e instanceof RemoteNewerError && e.reason === "merged" && e.remote.holdings.some((h) => h.symbol === "NVDA"));
  const remote = await fetchAccountState(uid, token);
  const nvda = remote.state?.holdings.find((h) => h.symbol === "NVDA");
  assert.equal(nvda?.shares, 5);
  assert.equal(remote.state?.cash, offline.cash);
  assert.deepEqual(remote.state?.watchlist, ["QQQ"]);
});

test("reset all data is allowed once the reset record is sent", withWorker, async () => {
  const { token, uid } = await newAccount("d@example.com");
  const phone = new MemStorage();
  await save(traded(), uid, token, phone);
  const blank = createInitialState();
  queueReset(phone, uid, blank, "reset");
  await save(blank, uid, token, phone);
  const remote = await fetchAccountState(uid, token);
  assert.equal(remote.state?.transactions[0]?.id, blank.transactions[0]?.id);
});

test("an old Worker without /account/log doesn't block saving", async () => {
  const storage = new MemStorage();
  const s = traded();
  queueNewRecords(storage, "u9", s);
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Not found." }), { status: 404 })) as typeof fetch;
  assert.equal(await flushOutbox("u9", "t", storage), 0);
  assert.ok(readOutbox(storage, "u9").length > 0, "kept for when the Worker is updated");
});
