/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 23, 2026: server side of the assessment's ledger / sync findings (F05, F29, F38, F39, F40,
// F45, F54, F55 and the Start fresh revert found with F54). The app's suite runs the same scenarios
// end to end (src/lib/ledger-sync-dec23.test.ts); this one runs in the Worker's own CI job.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { readState, saveState } from "../src/account-state";
import { applyBuy, applyLedgerTx, applySell, applySplit, emptyHistory, lifetimeRealized, rollActivity, SYNC_MAX_BYTES } from "../src/ledger-core";
import { GZIP_JSON, readJson } from "../src/http";
import { cleanTx, judgeSnapshot, logStamp, mergeLogIntoState, seedLogFromState, type LogDoc } from "../src/trade-log";
import { parseYahooSplits, resetSplitCache } from "../src/splits";
import { ctx, FakeKV, makeEnv, mockFetch, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 23, 15, 0, 0);
const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 20, 15, 0, 0) + minutes * 60_000).toISOString();
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const make = () => ({ id: uuid(), name: "X", createdAt: iso(0), updatedAt: iso(0) });

type State = Record<string, any>;
function account(cash = 1000, at = 0, note = "Fresh start"): State {
  const t = iso(at);
  return {
    version: 6,
    profileName: "C",
    onboardedAt: t,
    profileSetupAt: t,
    profile: { experiences: [], focuses: [], avatarColor: "#0d9488", goals: [] },
    cash,
    holdings: [],
    theses: [],
    transactions: [{ id: uuid(), type: "deposit", amount: cash, cashAfter: cash, note, createdAt: t }],
    orders: [],
    snapshots: [],
    createdAt: t,
    updatedAt: t,
  };
}
function trade(s: State, type: "buy" | "sell", symbol: string, shares: number, price: number, minutes: number): State {
  const at = iso(minutes);
  const r = type === "buy" ? applyBuy<any>(s.cash, s.holdings, { symbol, shares, price }, at, make) : applySell<any>(s.cash, s.holdings, { symbol, shares, price }, at);
  if (!r.ok) throw new Error(r.reason);
  const tx = { id: uuid(), type, symbol, shares, price, amount: Math.round(shares * price * 100) / 100, cashAfter: r.cash, note: "", createdAt: at, ...(type === "sell" ? { realizedGain: r.realizedGain } : {}) };
  return { ...s, cash: r.cash, holdings: r.holdings, transactions: [...s.transactions, tx], updatedAt: at };
}
const payload = (state: State) => ({ schemaVersion: state.version, updatedAt: state.updatedAt, state });

describe("ledger-core: one set of rules for the app and the Worker", () => {
  it("F39: realized P/L adds up the same however a position is sold", () => {
    let cash = 1000;
    let h: any[] = [];
    for (const price of [100, 101, 101]) {
      const r = applyBuy<any>(cash, h, { symbol: "A", shares: 1, price }, iso(1), make);
      if (!r.ok) throw new Error();
      ({ cash, holdings: h } = r);
    }
    const all = applySell<any>(cash, h, { symbol: "A", shares: 3, price: 102 }, iso(2));
    let total = 0;
    let rest = h;
    let c = cash;
    for (let i = 0; i < 3; i += 1) {
      const r = applySell<any>(c, rest, { symbol: "A", shares: 1, price: 102 }, iso(3));
      if (!r.ok) throw new Error();
      total += r.realizedGain;
      ({ cash: c, holdings: rest } = r);
    }
    expect(all.ok && all.realizedGain).toBe(4);
    expect(Math.round(total * 100) / 100).toBe(4);
    expect(all.ok && all.cash).toBe(c);
  });

  it("F45: impossible entries are rejected, not turned into cash or shares", () => {
    expect(applyLedgerTx<any>(1000, [], { type: "sell", symbol: "A", shares: 1, price: 100, amount: 100, createdAt: iso(1) }, make)).toEqual({ ok: false, reason: "no-position" });
    expect(applyLedgerTx<any>(100, [], { type: "buy", symbol: "A", shares: 8, price: 100, amount: 800, createdAt: iso(1) }, make)).toEqual({ ok: false, reason: "insufficient-cash" });
    expect(applyLedgerTx<any>(100, [], { type: "withdraw", amount: 200, createdAt: iso(1) }, make)).toEqual({ ok: false, reason: "insufficient-cash" });
  });

  it("F38: a split multiplies the shares held on its date, same cost basis, no cash", () => {
    const h = [{ symbol: "A", shares: 2, avgCost: 100, costBasis: 200 }];
    const r = applySplit<any>(500, h, { symbol: "A", shares: 2, ratio: 2 }, iso(5));
    expect(r.ok && r.holdings[0]).toMatchObject({ shares: 4, avgCost: 50, costBasis: 200 });
    expect(r.ok && r.cash).toBe(500);
    const reverse = applySplit<any>(500, [{ symbol: "A", shares: 10, avgCost: 1 }], { symbol: "A", shares: 10, ratio: 0.1 }, iso(5));
    expect(reverse.ok && reverse.holdings[0]).toMatchObject({ shares: 1, avgCost: 10, costBasis: 10 });
  });

  it("F01/F59: entries rolling off the 1,000 list keep their P/L and their plans/reviews", () => {
    const txs = [
      { id: "s", type: "sell", realizedGain: 10, amount: 110, review: { rating: 4 } },
      { id: "b", type: "buy", amount: 100, plan: { why: "w", exit: "e", risk: 1 } },
      ...Array.from({ length: 1000 }, (_, i) => ({ id: `d${i}`, type: "deposit", amount: 1 })),
    ];
    const r = rollActivity(txs as any[], emptyHistory());
    expect(r.transactions).toHaveLength(1000);
    expect(r.history).toMatchObject({ trimmed: 2, realized: 10 });
    expect(r.history.journal.map((t) => t.id)).toEqual(["s", "b"]);
    expect(lifetimeRealized(r.transactions, r.history)).toBe(10);
  });

  it("F29: the Worker accepts every entry type the app writes, including splits", () => {
    expect(cleanTx({ id: "a", type: "split", symbol: "A", shares: 2, ratio: 2, amount: 0, cashAfter: 0, createdAt: iso(1) })).not.toBeNull();
    expect(cleanTx({ id: "a", type: "split", symbol: "A", shares: 2, amount: 0, cashAfter: 0, createdAt: iso(1) })).toBeNull();
    expect(SYNC_MAX_BYTES).toBe(1_000_000);
  });
});

describe("trade log merge", () => {
  it("F45: a second sale of the same share from another device is kept as a note, not as $100", () => {
    const bought = trade(account(), "buy", "A", 1, 100, 1);
    const soldHere = trade(bought, "sell", "A", 1, 100, 2);
    const soldThere = trade(bought, "sell", "A", 1, 100, 3);
    const doc = seedLogFromState(soldThere, NOW);
    const m = mergeLogIntoState(soldHere, doc, NOW);
    expect(m.state.cash).toBe(1000);
    expect(m.state.holdings).toHaveLength(0);
    expect(m.voidedTx).toBe(1);
    const note = (m.state.transactions as any[]).find((t) => t.type === "order");
    expect(note.note).toMatch(/sale from another device wasn't applied/);
    expect(note.amount).toBe(0);
  });

  it("F45: two $800 buys from $1,000 can't both happen", () => {
    const start = account();
    const a = trade(start, "buy", "A", 8, 100, 1);
    const b = trade(start, "buy", "B", 8, 100, 2);
    const m = mergeLogIntoState(a, seedLogFromState(b, NOW), NOW);
    expect(m.state.cash).toBe(200);
    expect(m.state.holdings).toHaveLength(1);
  });

  it("a merge that runs past 1,000 entries rolls the oldest into the history", () => {
    let s = trade(trade(account(1000), "buy", "A", 1, 100, 1), "sell", "A", 1, 110, 2);
    const deps = Array.from({ length: 999 }, (_, i) => ({ id: uuid(), type: "deposit", amount: 1, cashAfter: 0, note: "", createdAt: iso(10 + i) }));
    s = { ...s, transactions: [...s.transactions, ...deps].slice(-1000) };
    const extra = { ...s, transactions: [...s.transactions, { id: uuid(), type: "deposit", amount: 1, cashAfter: 0, note: "", createdAt: iso(5000) }] };
    const m = mergeLogIntoState(s, seedLogFromState(extra, NOW), NOW);
    expect(m.state.transactions).toHaveLength(1000);
    expect(lifetimeRealized(m.state.transactions as any[], m.state.history)).toBe(10);
  });
});

describe("account routes", () => {
  let kv: FakeKV;
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  let mail = resendMock();
  const req = (path: string, init: { body?: unknown; token?: string; raw?: BodyInit; type?: string } = {}) => {
    const headers: Record<string, string> = { "Content-Type": init.type ?? "application/json", "CF-Connecting-IP": "203.0.113.60", Origin: PAGES };
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
    return new Request(`https://api.test${path}`, { method: body === undefined ? "GET" : "POST", headers, body });
  };
  const call = async (path: string, init: Parameters<typeof req>[1] = {}, now = NOW) => {
    const res = await handle(req(path, init), env, ctx, mail.f, now);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
  };
  beforeEach(async () => {
    resetAccountLimiters();
    mail = resendMock();
    kv = new FakeKV();
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, kv);
    await call("/auth/signup", { body: { email: "l23@example.com", password: "a long passphrase" } });
    token = (await call("/auth/verify", { body: { email: "l23@example.com", code: mail.codeOf() } })).body.token as string;
  });

  it("F55: the quick check reports a trade that only reached the log", async () => {
    const s = account();
    expect((await call("/account/state", { token, body: { payload: payload(s), baseRevision: 0 } })).body.revision).toBe(1);
    const first = await call("/account/state", { token });
    const logAt = first.body.logAt as string;
    expect(logAt).toBeTruthy();
    expect((await call(`/account/state?known=1&log=${encodeURIComponent(logAt)}`, { token })).body.unchanged).toBe(true);
    const traded = trade(s, "buy", "A", 1, 100, 5);
    await call("/account/log", { token, body: { records: [{ k: "tx", d: traded.transactions[1] }] } }, NOW + 1000);
    const poll = await call(`/account/state?known=1&log=${encodeURIComponent(logAt)}`, { token });
    expect(poll.body.unchanged).toBeUndefined();
    expect(poll.body.payload.state.holdings.map((h: any) => h.symbol)).toEqual(["A"]);
    // Older apps (no log stamp in the query) keep the old answer.
    expect((await call("/account/state?known=1", { token })).body.unchanged).toBe(true);
  });

  it("F54: a restore record lets an earlier copy replace the account without the later purchase coming back", async () => {
    const start = account();
    await call("/account/state", { token, body: { payload: payload(start), baseRevision: 0 } });
    const bought = trade(start, "buy", "A", 1, 100, 10);
    await call("/account/log", { token, body: { records: [{ k: "tx", d: bought.transactions[1] }] } });
    await call("/account/state", { token, body: { payload: payload(bought), baseRevision: 1 } });
    const restored = { ...start, updatedAt: iso(20) };
    await call("/account/log", { token, body: { records: [{ k: "restore", at: iso(20), d: { anchor: start.transactions[0].id, since: start.transactions[0].createdAt } }] } });
    const r = await call("/account/state", { token, body: { payload: payload(restored), baseRevision: 2 } });
    expect(r.status).toBe(200);
    expect(r.body.merged).toBeUndefined();
    const got = await call("/account/state", { token });
    expect(got.body.payload.state.cash).toBe(1000);
    expect(got.body.payload.state.holdings).toHaveLength(0);
    // A trade made after the switch is merged as usual.
    const later = trade(restored, "buy", "B", 1, 50, 30);
    await call("/account/log", { token, body: { records: [{ k: "tx", d: later.transactions[1] }] } });
    expect((await call("/account/state", { token })).body.payload.state.holdings.map((h: any) => h.symbol)).toEqual(["B"]);
  });

  it("Start fresh after its deposit already reached the log is accepted (not reverted as an older history)", async () => {
    const s = trade(account(), "buy", "A", 1, 100, 1);
    await call("/account/log", { token, body: { records: s.transactions.map((d: any) => ({ k: "tx", d })) } });
    await call("/account/state", { token, body: { payload: payload(s), baseRevision: 0 } });
    const fresh = account(5000, 60);
    await call("/account/log", { token, body: { records: [{ k: "tx", d: fresh.transactions[0] }] } }, NOW + 60_000);
    const uid = (await call("/auth/me", { token })).body.account.id as string;
    const doc = JSON.parse(kv.store.get(`acct:log:${uid}`) ?? "null") as LogDoc;
    expect(judgeSnapshot(fresh, doc).kind).toBe("new-epoch");
    const r = await call("/account/state", { token, body: { payload: payload(fresh), baseRevision: 1 } }, NOW + 60_000);
    expect(r.status).toBe(200);
  });

  it("F40: a gzip-compressed save is read (limit on the decompressed size)", async () => {
    const s = account();
    const text = JSON.stringify({ payload: payload(s), baseRevision: 0 });
    const gz = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    const r = await call("/account/state", { token, raw: gz, type: GZIP_JSON });
    expect(r.status).toBe(200);
    expect(r.body.revision).toBe(1);
    // Over the limit once decompressed: refused.
    const big = new Uint8Array(await new Response(new Blob(["[" + "0,".repeat(600_000) + "0]"]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
    expect(await readJson(new Request("https://x", { method: "POST", headers: { "Content-Type": GZIP_JSON }, body: big }), 1_000_000)).toBeNull();
    // Bytes, not characters.
    expect(await readJson(new Request("https://x", { method: "POST", body: JSON.stringify("é".repeat(600)) }), 1000)).toBeNull();
  });

  it("logStamp reads the log's time without parsing it", () => {
    expect(logStamp(JSON.stringify({ v: 1, updatedAt: "2026-12-23T15:00:00.000Z", records: [] }))).toBe("2026-12-23T15:00:00.000Z");
    expect(logStamp(null)).toBeNull();
  });
});

describe("F05: concurrent saves", () => {
  it("of two saves from the same revision only the one that stayed is confirmed", async () => {
    const kv = new FakeKV() as unknown as KVNamespace;
    const p = (name: string) => ({ schemaVersion: 6, updatedAt: iso(1), state: { version: 6, profileName: name, updatedAt: iso(1) } });
    await saveState(kv, "u", p("start"), 0, false, NOW);
    const [a, b] = await Promise.all([saveState(kv, "u", p("A"), 1, false, NOW), saveState(kv, "u", p("B"), 1, false, NOW)]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    const stored = await readState(kv, "u");
    const winner = a.ok ? "A" : "B";
    expect(stored?.payload.state.profileName).toBe(winner);
  });
});

describe("F38: /splits", () => {
  beforeEach(() => resetSplitCache());
  it("parses Yahoo split events into ratios", () => {
    const events = parseYahooSplits("NVDA", { chart: { result: [{ events: { splits: { a: { date: 1717853400, numerator: 10, denominator: 1 }, b: { date: 1, numerator: 1, denominator: 1 } } } }] } });
    expect(events).toEqual([{ symbol: "NVDA", date: "2024-06-08T13:30:00.000Z", ratio: 10, label: "10-for-1" }]);
  });
  it("answers per symbol and lists the ones the source couldn't answer", async () => {
    const { f, calls } = mockFetch([
      ["/chart/NVDA", () => new Response(JSON.stringify({ chart: { result: [{ events: { splits: { x: { date: 1717853400, numerator: 10, denominator: 1 } } } }] } }))],
      ["/chart/AAPL", () => new Response(JSON.stringify({ chart: { result: [{}] } }))],
      ["/chart/BAD", () => new Response("x", { status: 500 })],
    ]);
    const env = makeEnv({}, null);
    const res = await handle(new Request("https://api.test/splits?symbols=NVDA,AAPL,BAD", { headers: { Origin: PAGES } }), env, ctx, f, NOW);
    const body = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(body.splits.map((s: any) => s.symbol)).toEqual(["NVDA"]);
    expect(body.missing).toEqual(["BAD"]);
    // Cached: asking again doesn't refetch the answered symbols.
    await handle(new Request("https://api.test/splits?symbols=NVDA", { headers: { Origin: PAGES } }), env, ctx, f, NOW + 1000);
    expect(calls.filter((c) => c.url.includes("/chart/NVDA"))).toHaveLength(1);
    expect((await handle(new Request("https://api.test/splits?symbols=" + Array.from({ length: 30 }, (_, i) => `S${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`).join(","), { headers: { Origin: PAGES } }), env, ctx, f, NOW)).status).toBe(400);
  });
});
