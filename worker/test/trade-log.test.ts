/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 20, 2026: trade-by-trade server log + daily backups, so no bad sync can wipe an account.
import { beforeEach, describe, expect, it } from "vitest";
import worker, { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { BACKUP_CRON, BACKUP_KEEP_DAYS, backupDaysFor, readAccountBackup, runDailyBackup } from "../src/backups";
import { anchorOf, appendRecords, cleanRecord, emptyLog, judgeSnapshot, mergeLogIntoState, seedLogFromState, type LogDoc } from "../src/trade-log";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 20, 20, 0, 0);
const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 18, 15, 0, 0) + minutes * 60_000).toISOString();
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

type State = Record<string, any>;
function account(opts: { note?: string; cash?: number; at?: number; setup?: boolean } = {}): State {
  const at = iso(opts.at ?? 0);
  const cash = opts.cash ?? 10_000;
  return {
    version: 6,
    profileName: "",
    onboardedAt: opts.setup ? at : null,
    profileSetupAt: opts.setup ? at : null,
    profile: { experiences: ["some"], focuses: [], avatarColor: "#0d9488", goals: [] },
    cash,
    holdings: [],
    theses: [],
    transactions: [{ id: uuid(), type: "deposit", amount: cash, cashAfter: cash, note: opts.note ?? "Fresh start", createdAt: at }],
    watchlist: [],
    alerts: [],
    orders: [],
    snapshots: [],
    createdAt: at,
    updatedAt: at,
  };
}
function buy(s: State, symbol: string, shares: number, price: number, minutes: number): State {
  const amount = Math.round(shares * price * 100) / 100;
  const cash = Math.round((s.cash - amount) * 100) / 100;
  const at = iso(minutes);
  const h = s.holdings.find((x: any) => x.symbol === symbol);
  const holdings = h
    ? s.holdings.map((x: any) => (x === h ? { ...x, shares: x.shares + shares, avgCost: (x.shares * x.avgCost + amount) / (x.shares + shares), updatedAt: at } : x))
    : [...s.holdings, { id: uuid(), symbol, name: symbol, shares, avgCost: price, createdAt: at, updatedAt: at }];
  const tx = { id: uuid(), type: "buy", symbol, shares, price, amount, cashAfter: cash, note: "", createdAt: at };
  return { ...s, cash, holdings, transactions: [...s.transactions, tx], updatedAt: at };
}
/** The seeded starter demo a signed-out phone opens (the Dec 18-20 overwrite). */
function starterDemo(minutes: number): State {
  const s = account({ note: "Starting balance", cash: 30_000, at: minutes });
  const at = iso(minutes);
  return {
    ...s,
    cash: 25_000,
    holdings: [{ id: uuid(), symbol: "VTI", name: "VTI", shares: 20, avgCost: 250, createdAt: at, updatedAt: at }],
    transactions: [...s.transactions, { id: uuid(), type: "buy", symbol: "VTI", shares: 20, price: 250, amount: 5000, cashAfter: 25_000, note: "Opening position", createdAt: at }],
    updatedAt: iso(minutes + 1),
  };
}
const payload = (state: State) => ({ schemaVersion: state.version, updatedAt: state.updatedAt, state });

let mail = resendMock();
function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.50", Origin: PAGES };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
async function call(env: ReturnType<typeof makeEnv>, path: string, init: { body?: unknown; token?: string } = {}, now = NOW) {
  const res = await handle(req(path, init), env, ctx, mail.f, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}
async function signUp(env: ReturnType<typeof makeEnv>, email: string) {
  await call(env, "/auth/signup", { body: { email, password: "a long passphrase" } });
  return (await call(env, "/auth/verify", { body: { email, code: mail.codeOf() } })).body.token as string;
}
const uidOf = async (env: ReturnType<typeof makeEnv>, token: string) => (await call(env, "/auth/me", { token })).body.account.id as string;

describe("trade log over HTTP", () => {
  let kv: FakeKV;
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  beforeEach(async () => {
    resetAccountLimiters();
    mail = resendMock();
    kv = new FakeKV();
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, kv);
    token = await signUp(env, "log@example.com");
  });

  it("an account saved before logs existed gets its log started from its copy on first load (no loss)", async () => {
    const uid = await uidOf(env, token);
    const s = buy(buy(account({ setup: true }), "AAPL", 5, 200, 10), "NVDA", 3, 150, 20);
    // Written the old way: just the snapshot, no log.
    kv.store.set(`acct:state:${uid}`, JSON.stringify({ revision: 22, updatedAt: s.updatedAt, savedAt: s.updatedAt, payload: payload(s) }));
    const got = await call(env, "/account/state", { token });
    expect(got.body.revision).toBe(22);
    expect(got.body.merged).toBeUndefined();
    expect(got.body.payload.state.transactions).toHaveLength(3);
    const log = JSON.parse(kv.store.get(`acct:log:${uid}`) ?? "null") as LogDoc;
    expect(log.records.filter((r) => r.k === "tx")).toHaveLength(3);
    expect(log.records.some((r) => r.k === "profile")).toBe(true);
    expect(log.records.some((r) => r.k === "epoch")).toBe(true);
  });

  it("each trade is its own record: idempotent by id, and a repeat costs no KV write", async () => {
    const s = buy(account(), "SPY", 3, 600, 5);
    const rec = { k: "tx", d: s.transactions[1] };
    const first = await call(env, "/account/log", { token, body: { records: [rec] } });
    expect(first.body).toMatchObject({ ok: true, accepted: 1, changed: 1 });
    const writes = kv.writes;
    const again = await call(env, "/account/log", { token, body: { records: [rec, rec] } });
    expect(again.body).toMatchObject({ ok: true, changed: 0 });
    expect(kv.writes).toBe(writes);
    // Junk is dropped, not stored.
    const junk = await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: { id: "x", type: "steal", amount: -1 } }, { k: "nope" }] } });
    expect(junk.body).toMatchObject({ accepted: 0, rejected: 2 });
    expect((await call(env, "/account/log", { token, body: { records: "no" } })).status).toBe(400);
    expect((await call(env, "/account/log", { body: { records: [] } })).status).toBe(401);
  });

  it("REGRESSION Dec 20: a starter demo force-saved over an account with trades is refused; trades survive", async () => {
    const mine = buy(buy(account({ setup: true }), "AAPL", 5, 200, 10), "MSFT", 2, 480, 20);
    expect((await call(env, "/account/state", { token, body: { payload: payload(mine), baseRevision: 0 } })).body.revision).toBe(1);
    // The old app on a signed-out phone: newer demo, pushed with force (what wiped his trades).
    const demo = starterDemo(60);
    const hit = await call(env, "/account/state", { token, body: { payload: payload(demo), baseRevision: 1, force: true } });
    expect(hit.status).toBe(409);
    expect(hit.body.protected).toBe(true);
    expect(hit.body.conflict.payload.state.holdings.map((h: any) => h.symbol).sort()).toEqual(["AAPL", "MSFT"]);
    // Also without force and with the right revision.
    expect((await call(env, "/account/state", { token, body: { payload: payload(demo), baseRevision: 1 } })).status).toBe(409);
    const got = await call(env, "/account/state", { token });
    expect(got.body.revision).toBe(1);
    expect(got.body.payload.state.transactions.map((t: any) => t.symbol).filter(Boolean)).toEqual(["AAPL", "MSFT"]);
    // The demo is kept in the backup slot, written once however often the old app retries.
    const backup = await call(env, "/account/backup", { token });
    expect(backup.body).toMatchObject({ exists: true, reason: "blocked-overwrite" });
    const writes = kv.writes;
    await call(env, "/account/state", { token, body: { payload: payload(demo), baseRevision: 1, force: true } });
    expect(kv.writes).toBe(writes);
  });

  it("a copy of the same account missing a logged trade gets it merged back (cash + position)", async () => {
    const base = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    await call(env, "/account/state", { token, body: { payload: payload(base), baseRevision: 0 } });
    // Device A trades NVDA; its record reaches the log, but its snapshot save never lands.
    const withNvda = buy(base, "NVDA", 4, 100, 20);
    await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: withNvda.transactions[2] }] } });
    // Device B (no NVDA) saves a change on top of revision 1.
    const b = { ...buy(base, "GOOGL", 1, 300, 30) };
    const saved = await call(env, "/account/state", { token, body: { payload: payload(b), baseRevision: 1 } });
    expect(saved.body).toMatchObject({ ok: true, revision: 2, merged: true });
    const st = saved.body.payload.state;
    expect(st.holdings.map((h: any) => h.symbol).sort()).toEqual(["AAPL", "GOOGL", "NVDA"]);
    expect(st.cash).toBe(10_000 - 1000 - 300 - 400);
    expect(st.transactions.map((t: any) => t.createdAt)).toEqual([...st.transactions.map((t: any) => t.createdAt)].sort());
    expect(new Date(st.updatedAt).getTime()).toBeGreaterThan(new Date(b.updatedAt).getTime());
    const got = await call(env, "/account/state", { token });
    expect(got.body.merged).toBeUndefined();
    expect(got.body.payload.state.holdings).toHaveLength(3);
  });

  it("a lost profile setup comes back from the log", async () => {
    const s = buy(account({ setup: true }), "AAPL", 1, 100, 5);
    await call(env, "/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    const noSetup = { ...s, profileSetupAt: null, onboardedAt: null, updatedAt: iso(9) };
    const saved = await call(env, "/account/state", { token, body: { payload: payload(noSetup), baseRevision: 1 } });
    expect(saved.body.merged).toBe(true);
    expect(saved.body.payload.state.profileSetupAt).toBe(s.profileSetupAt);
  });

  it("Start fresh is a deliberate new start: allowed, and old trades stay out of it", async () => {
    const s = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    await call(env, "/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    const fresh = { ...account({ at: 40, cash: 50_000 }), profileSetupAt: s.profileSetupAt, onboardedAt: s.onboardedAt };
    const saved = await call(env, "/account/state", { token, body: { payload: payload(fresh), baseRevision: 1 } });
    expect(saved.body).toMatchObject({ ok: true, revision: 2 });
    expect(saved.body.merged).toBeUndefined();
    const got = await call(env, "/account/state", { token });
    expect(got.body.payload.state.holdings).toEqual([]);
    expect(got.body.payload.state.cash).toBe(50_000);
    // The old copy can't come back over the fresh start either.
    expect((await call(env, "/account/state", { token, body: { payload: payload({ ...s, updatedAt: iso(50) }), baseRevision: 2, force: true } })).body.protected).toBe(true);
  });

  it("reset all data / import is allowed when the app sends a reset record first", async () => {
    const s = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    await call(env, "/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    const demo = starterDemo(60);
    await call(env, "/account/log", { token, body: { records: [{ k: "reset", at: iso(60), d: { anchor: anchorOf(demo), reason: "reset" } }] } });
    expect((await call(env, "/account/state", { token, body: { payload: payload(demo), baseRevision: 1 } })).body).toMatchObject({ ok: true, revision: 2 });
  });

  it("an untouched starter account can still be replaced by the demo the user played (first sign-in)", async () => {
    const untouched = starterDemo(0);
    await call(env, "/account/state", { token, body: { payload: payload(untouched), baseRevision: 0 } });
    const played = buy(starterDemo(30), "TSLA", 1, 400, 35);
    expect((await call(env, "/account/state", { token, body: { payload: payload(played), baseRevision: 1 } })).body).toMatchObject({ ok: true, revision: 2 });
  });

  it("a normal save costs one KV write; a save with a new trade costs two", async () => {
    const s = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    await call(env, "/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    let w = kv.writes;
    await call(env, "/account/state", { token, body: { payload: payload({ ...s, watchlist: ["SPY"], updatedAt: iso(11) }), baseRevision: 1 } });
    expect(kv.writes - w).toBe(1);
    w = kv.writes;
    const t = buy({ ...s, watchlist: ["SPY"] }, "SPY", 1, 600, 12);
    await call(env, "/account/state", { token, body: { payload: payload(t), baseRevision: 2 } });
    expect(kv.writes - w).toBe(2);
    // The app sends the trade record first; then the snapshot save adds no log write.
    w = kv.writes;
    const u = buy(t, "QQQ", 1, 500, 13);
    await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: u.transactions.at(-1) }] } });
    await call(env, "/account/state", { token, body: { payload: payload(u), baseRevision: 3 } });
    expect(kv.writes - w).toBe(2);
  });

  it("deleting the account deletes its log", async () => {
    const uid = await uidOf(env, token);
    await call(env, "/account/state", { token, body: { payload: payload(buy(account(), "AAPL", 1, 1, 1)), baseRevision: 0 } });
    expect(kv.store.has(`acct:log:${uid}`)).toBe(true);
    await call(env, "/auth/delete", { token, body: { password: "a long passphrase" } });
    expect(kv.store.has(`acct:log:${uid}`)).toBe(false);
  });
});

describe("trade log rules", () => {
  it("does not re-add trades trimmed at the 1,000-trade cap", () => {
    let s = account();
    for (let i = 0; i < 6; i += 1) s = buy(s, "AAPL", 1, 10, i + 1);
    const doc = seedLogFromState(s, NOW);
    // Oldest three (incl. the opening deposit) trimmed on purpose, as pushTransaction does.
    const trimmed = { ...s, transactions: s.transactions.slice(3) };
    expect(judgeSnapshot(trimmed, doc).kind).toBe("same");
    expect(mergeLogIntoState(trimmed, doc, NOW).changed).toBe(false);
  });

  it("keeps an order's newest version and adds missing orders", () => {
    const s = account();
    const order = { id: uuid(), symbol: "AAPL", side: "buy", type: "limit", shares: 1, triggerPrice: 100, status: "open", createdAt: iso(5), updatedAt: iso(5) };
    const doc = seedLogFromState(s, NOW);
    appendRecords(doc, [cleanRecord({ k: "order", d: { ...order, status: "cancelled", updatedAt: iso(9) } })!], NOW);
    expect(appendRecords(doc, [cleanRecord({ k: "order", d: order })!], NOW)).toBe(0);
    const merged = mergeLogIntoState({ ...s, orders: [order] }, doc, NOW);
    expect((merged.state.orders as any)[0].status).toBe("cancelled");
    expect(mergeLogIntoState(s, doc, NOW).state.orders).toHaveLength(1);
  });

  it("never merges one account's trades into a different account copy", () => {
    const mine = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    const doc = seedLogFromState(mine, NOW);
    const demo = starterDemo(60);
    expect(judgeSnapshot(demo, doc).kind).toBe("blocked");
    expect(mergeLogIntoState(demo, doc, NOW).changed).toBe(false);
    expect(judgeSnapshot(demo, null).kind).toBe("same");
    expect(judgeSnapshot(demo, emptyLog(NOW)).kind).toBe("same");
  });
});

describe("daily backups", () => {
  async function seeded() {
    const kv = new FakeKV();
    const a = buy(account({ setup: true }), "AAPL", 5, 200, 10);
    kv.store.set("acct:state:u1", JSON.stringify({ revision: 3, updatedAt: a.updatedAt, savedAt: a.updatedAt, payload: payload(a) }));
    kv.store.set("acct:state:u2", JSON.stringify({ revision: 1, updatedAt: a.updatedAt, savedAt: a.updatedAt, payload: payload(account()) }));
    kv.store.set("acct:log:u2", JSON.stringify(seedLogFromState(account(), NOW)));
    return { kv, a };
  }

  it("packs every account's copy + log into a chunk and a manifest, and starts missing logs", async () => {
    const { kv, a } = await seeded();
    const run = await runDailyBackup(kv as unknown as KVNamespace, NOW);
    expect(run).toMatchObject({ date: "2026-12-20", accounts: 2, chunks: 1, migrated: 1 });
    expect(kv.store.has("bk:2026-12-20:m")).toBe(true);
    expect(kv.store.has("acct:log:u1")).toBe(true);
    const back = (await readAccountBackup(kv as unknown as KVNamespace, "u1", "2026-12-20")) as any;
    expect(back.state.revision).toBe(3);
    expect(back.state.payload.state.transactions).toHaveLength(a.transactions.length);
    expect(back.log.records.length).toBeGreaterThan(0);
    expect(await backupDaysFor(kv as unknown as KVNamespace, "u1")).toEqual(["2026-12-20"]);
    // Writes: 1 migrated log + 1 chunk + 1 manifest.
    expect(kv.writes).toBe(3);
  });

  it(`keeps ${BACKUP_KEEP_DAYS} days and deletes older ones`, async () => {
    const { kv } = await seeded();
    // Oldest day first, as the cron runs them; each finished day prunes the ones that aged out.
    for (let d = 16; d >= 0; d -= 1) await runDailyBackup(kv as unknown as KVNamespace, NOW - d * 86_400_000);
    const days = await backupDaysFor(kv as unknown as KVNamespace, "u1");
    expect(days).toHaveLength(BACKUP_KEEP_DAYS);
    expect(days[0]).toBe("2026-12-20");
    expect(days.at(-1)).toBe("2026-12-07");
  });

  it("the daily cron and the 15-minute cron both run backup steps (Dec 23, 2026: backups run in steps)", async () => {
    const { kv } = await seeded();
    const env = makeEnv({}, kv);
    const waits: Promise<unknown>[] = [];
    const c = { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext;
    worker.scheduled({ cron: BACKUP_CRON } as ScheduledController, env, c);
    await Promise.all(waits);
    expect([...kv.store.keys()].some((k) => k.startsWith("bk:") && k.endsWith(":m"))).toBe(true);
    const writes = kv.writes;
    // The day is complete: a later 15-minute run only reads the manifest (no backup writes).
    worker.scheduled({ cron: "*/15 * * * *" } as ScheduledController, env, c);
    await Promise.all(waits);
    expect(kv.writes).toBe(writes);
  });
});
