/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 25, 2026: (1) "Change account size" starts a new run and keeps the old one under `pastRuns`;
// the Worker must accept it (the app sends a reset record first), never merge the old run's trades
// back into the new one, and keep the new fields through whole and section (patch) saves.
// (2) Edited open orders sync as a newer order version, keeping `editedAt`.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { LIMITS } from "../src/limits";
import { anchorOf, appendRecords, cleanRecord, emptyLog, judgeSnapshot, mergeLogIntoState, recordsFromState, seedLogFromState } from "../src/trade-log";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 25, 18, 0, 0);
const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 15, 0, 0) + minutes * 60_000).toISOString();
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
type State = Record<string, any>;

function run(size: number, at: number, extra: Partial<State> = {}): State {
  return {
    version: 7,
    profileName: "Pat",
    onboardedAt: iso(0),
    profileSetupAt: iso(0),
    profile: { experiences: ["some"], focuses: [], avatarColor: "#0d9488", goals: [] },
    cash: size,
    holdings: [],
    theses: [],
    transactions: [{ id: uuid(), type: "deposit", amount: size, cashAfter: size, note: "Starting balance", createdAt: iso(at) }],
    watchlist: [],
    alerts: [],
    orders: [],
    snapshots: [],
    startingSize: size,
    pastRuns: [],
    createdAt: iso(0),
    updatedAt: iso(at),
    ...extra,
  };
}
function buy(s: State, symbol: string, shares: number, price: number, minutes: number): State {
  const amount = Math.round(shares * price * 100) / 100;
  const cash = Math.round((s.cash - amount) * 100) / 100;
  const at = iso(minutes);
  const tx = { id: uuid(), type: "buy", symbol, shares, price, amount, cashAfter: cash, note: "", createdAt: at };
  return { ...s, cash, holdings: [...s.holdings, { id: uuid(), symbol, name: symbol, shares, avgCost: price, createdAt: at, updatedAt: at }], transactions: [...s.transactions, tx], updatedAt: at };
}
/** What the app's changeAccountSize produces: a new run, the old one archived under pastRuns. */
function resized(old: State, size: number, at: number): State {
  const past = { id: uuid(), startingSize: old.startingSize, startedAt: old.transactions[0].createdAt, endedAt: iso(at), endValue: 25_100, returnPct: 0.4, spyReturnPct: 0.2, realized: 0, trades: 1, holdings: [], transactions: old.transactions, journal: [], theses: [], snapshots: [], reports: [] };
  return run(size, at, { pastRuns: [...(old.pastRuns ?? []), past], watchlist: old.watchlist });
}
const payload = (state: State) => ({ schemaVersion: state.version, updatedAt: state.updatedAt, state });

let mail = resendMock();
function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.77", Origin: PAGES };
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

describe("Change account size: the Worker keeps the new run and its past runs", () => {
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  beforeEach(async () => {
    resetAccountLimiters();
    mail = resendMock();
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, new FakeKV());
    token = await signUp(env, "resize@example.com");
  });

  it("with the reset record first, the new run is accepted; the old run's trades are not merged back", async () => {
    const old = buy(run(25_000, 1), "AAPL", 10, 200, 10);
    expect((await call(env, "/account/state", { token, body: { payload: payload(old), baseRevision: 0 } })).body).toMatchObject({ ok: true, revision: 1 });
    await call(env, "/account/log", { token, body: { records: old.transactions.map((d: State) => ({ k: "tx", d })) } });
    const next = resized(old, 1_000_000, 60);
    // Without the reset record a different history can't replace an account with the user's trades.
    expect((await call(env, "/account/state", { token, body: { payload: payload(next), baseRevision: 1 } })).body.protected).toBe(true);
    // The app sends reason "resize" first (store.tsx replaceRun → noteReset).
    await call(env, "/account/log", { token, body: { records: [{ k: "reset", at: iso(60), d: { anchor: anchorOf(next), reason: "resize" } }] } });
    expect((await call(env, "/account/state", { token, body: { payload: payload(next), baseRevision: 1 } })).body).toMatchObject({ ok: true, revision: 2 });
    const got = (await call(env, "/account/state", { token })).body.payload.state;
    expect(got.cash).toBe(1_000_000);
    expect(got.startingSize).toBe(1_000_000);
    expect(got.holdings).toEqual([]);
    expect(got.transactions).toHaveLength(1);
    expect(got.pastRuns).toHaveLength(1);
    expect(got.pastRuns[0].transactions.map((t: State) => t.id)).toEqual(old.transactions.map((t: State) => t.id));
    // The old run can't come back over the new one.
    expect((await call(env, "/account/state", { token, body: { payload: payload({ ...old, updatedAt: iso(70) }), baseRevision: 2, force: true } })).body.protected).toBe(true);
  });

  it("section saves carry startingSize and pastRuns like any other section", async () => {
    const s = run(10_000, 1);
    await call(env, "/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    const t: State = { ...resized(s, 5_000, 30), transactions: s.transactions, cash: 10_000, startingSize: 10_000, updatedAt: iso(31) };
    const patch = { set: { pastRuns: t.pastRuns, updatedAt: t.updatedAt }, unset: [], length: JSON.stringify(t).length };
    const res = await call(env, "/account/state", { token, body: { patch, baseRevision: 1 } });
    expect(res.body).toMatchObject({ ok: true, revision: 2 });
    const got = (await call(env, "/account/state", { token })).body.payload.state;
    expect(got.pastRuns).toHaveLength(1);
    expect(got.startingSize).toBe(10_000);
  });
});

describe("trade log units", () => {
  it("a snapshot's records never include past runs; a resize reset record makes the new run a new epoch", () => {
    const old = buy(run(25_000, 1), "AAPL", 10, 200, 10);
    const doc = seedLogFromState(old, NOW);
    const next = resized(old, 50_000, 60);
    expect(recordsFromState(next).filter((r) => r.k === "tx")).toHaveLength(1);
    expect(judgeSnapshot(next, doc)).toEqual({ kind: "blocked", reason: "different-lineage" });
    const reset = cleanRecord({ k: "reset", at: iso(60), d: { anchor: anchorOf(next), reason: "resize" } });
    expect(reset?.d.reason).toBe("resize");
    appendRecords(doc, [reset!], NOW);
    expect(judgeSnapshot(next, doc)).toEqual({ kind: "new-epoch", reason: "reset" });
    // Merging the log into the new run adds nothing from the old run.
    expect(mergeLogIntoState(next, doc, NOW).changed).toBe(false);
  });

  it("an edited order is a newer order version: editedAt survives, a stale copy gets the edit back", () => {
    const s = run(10_000, 1);
    const order = { id: uuid(), symbol: "AAPL", side: "buy", type: "limit", shares: 10, triggerPrice: 180, status: "open", createdAt: iso(5), updatedAt: iso(5) };
    const doc = seedLogFromState({ ...s, orders: [order] }, NOW);
    const edited = { ...order, shares: 12, type: "stop", triggerPrice: 175.5, updatedAt: iso(9), editedAt: iso(9) };
    const rec = cleanRecord({ k: "order", d: edited });
    expect(rec?.d.editedAt).toBe(iso(9));
    expect(appendRecords(doc, [rec!], NOW)).toBe(1);
    // An older version arriving later doesn't undo the edit.
    expect(appendRecords(doc, [cleanRecord({ k: "order", d: order })!], NOW)).toBe(0);
    const merged = mergeLogIntoState({ ...s, orders: [order] }, doc, NOW);
    expect(merged.changed).toBe(true);
    expect((merged.state.orders as State[])[0]).toMatchObject({ shares: 12, type: "stop", triggerPrice: 175.5, editedAt: iso(9) });
  });

  it("shared limits include the starting-size bounds and past-run caps", () => {
    expect(LIMITS.minStartingSize).toBe(1_000);
    expect(LIMITS.maxStartingSize).toBe(1_000_000);
    expect(LIMITS.maxPastRuns).toBe(5);
    expect(LIMITS.maxStartingSize).toBeLessThanOrEqual(LIMITS.maxMoney);
    expect(emptyLog(NOW).records).toEqual([]);
  });
});

describe("edited filled trades (Dec 25, 2026)", () => {
  const tx = (extra: State = {}): State => ({ id: "tx-edit-1", type: "buy", symbol: "AAPL", shares: 10, price: 100, amount: 1000, cashAfter: 9000, note: "", createdAt: iso(5), ...extra });
  const edited = (): State => tx({ price: 90, amount: 900, cashAfter: 9100, edits: [{ at: iso(30), shares: 10, price: 100, amount: 1000 }] });

  it("the log keeps the edit: an older copy of the trade (no edits) can't undo it, a newer edit replaces it", () => {
    const doc = emptyLog(NOW);
    appendRecords(doc, [cleanRecord({ k: "tx", d: tx() })!], NOW);
    expect(appendRecords(doc, [cleanRecord({ k: "tx", d: edited() })!], NOW)).toBe(1);
    expect(doc.records[0]!.d).toMatchObject({ price: 90, amount: 900 });
    // A device that never saw the edit re-sends the original: the edit stays.
    appendRecords(doc, [cleanRecord({ k: "tx", d: tx({ review: { rating: 4, lesson: "", reviewedAt: iso(40) } }) })!], NOW);
    expect(doc.records[0]!.d).toMatchObject({ price: 90, amount: 900, review: { rating: 4 } });
    expect((doc.records[0]!.d.edits as unknown[]).length).toBe(1);
    const twice = { ...edited(), price: 95, amount: 950, edits: [...(edited().edits as unknown[]), { at: iso(50), shares: 10, price: 90, amount: 900 }] };
    appendRecords(doc, [cleanRecord({ k: "tx", d: twice })!], NOW);
    expect(doc.records[0]!.d).toMatchObject({ price: 95 });
    // Too many edits on one trade is not a trade the app could make.
    expect(cleanRecord({ k: "tx", d: { ...edited(), edits: Array.from({ length: LIMITS.maxTxEdits + 1 }, () => ({ at: iso(1), shares: 1, price: 1, amount: 1 })) } })).toBeNull();
  });

  it("GET /dayrange: that New York day's low and high from Yahoo's daily bars; 404 without data; input checked", async () => {
    const { handleDayRangeRoute, parseDayRange, resetDayRangeCache } = await import("../src/day-range");
    resetDayRangeCache();
    const day = Date.UTC(2026, 11, 18, 14, 30) / 1000; // Dec 18, 9:30 AM New York
    const body = { chart: { result: [{ timestamp: [day - 86_400, day, day + 86_400], indicators: { quote: [{ low: [190, 195.123, 199], high: [196, 201.456, 205] }] } }] } };
    expect(parseDayRange(body, "2026-12-18")).toEqual({ low: 195.12, high: 201.46 });
    expect(parseDayRange(body, "2026-12-25")).toBeNull();
    let calls = 0;
    const f = (async () => {
      calls += 1;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const at = (q: string) => new URL(`https://api.test/dayrange?${q}`);
    expect(await handleDayRangeRoute(at("symbol=aapl&date=2026-12-18"), "1.1.1.1", f, NOW)).toEqual({ status: 200, body: { symbol: "AAPL", date: "2026-12-18", low: 195.12, high: 201.46 } });
    await handleDayRangeRoute(at("symbol=AAPL&date=2026-12-18"), "1.1.1.1", f, NOW);
    expect(calls).toBe(1);
    expect((await handleDayRangeRoute(at("symbol=AAPL&date=2026-12-20"), "1.1.1.1", f, NOW)).status).toBe(404);
    expect((await handleDayRangeRoute(at("symbol=../x&date=2026-12-18"), "1.1.1.1", f, NOW)).status).toBe(400);
    expect((await handleDayRangeRoute(at("symbol=AAPL&date=2030-01-01"), "1.1.1.1", f, NOW)).status).toBe(400);
    expect((await handleDayRangeRoute(at("symbol=AAPL&date=yesterday"), "1.1.1.1", f, NOW)).status).toBe(400);
    const down = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect((await handleDayRangeRoute(at("symbol=MSFT&date=2026-12-18"), "1.1.1.1", down, NOW)).status).toBe(502);
    // Through the router, with CORS.
    const env = makeEnv({}, new FakeKV());
    const res = await handle(new Request("https://api.test/dayrange?symbol=AAPL&date=2026-12-18", { headers: { Origin: PAGES, "CF-Connecting-IP": "203.0.113.9" } }), env, ctx, f, NOW);
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(PAGES);
  });
});
