/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 25, 2026: (5) the Worker checks edited fill prices with the app's rule (that day's low–high from
// /dayrange, else ±20% of the original) on every sync, so a modified app can't bypass it; plus the
// v8 fields (realistic-mode costs, order↔trade link) survive sync, the shared ledger applies the
// commission, and the weekly recap notes edited trades.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { checkTradeEdits, editProblemText, MAX_RANGE_LOOKUPS, nyMarketDate } from "../src/edit-check";
import { resetDayRangeCache } from "../src/day-range";
import { applyLedgerTx } from "../src/ledger-core";
import { LIMITS } from "../src/limits";
import { buildRecap, recapEmail } from "../src/recap";
import { appendRecords, cleanRecord, emptyLog, mergeLogIntoState, type LogDoc } from "../src/trade-log";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 25, 18, 0, 0);
const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 24, 15, 0, 0) + minutes * 60_000).toISOString(); // Dec 24, 10:00 AM New York
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
type State = Record<string, any>;

/** Yahoo's chart API for AAPL on Dec 24, 2026: low 95, high 101 (other symbols: 404; "DOWN": 500). */
let yahooCalls = 0;
const yahoo = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url).hostname !== "query1.finance.yahoo.com") return new Response("not mocked", { status: 599 });
  yahooCalls += 1;
  if (url.includes("/DOWN?")) return new Response("", { status: 500 });
  if (!url.includes("/AAPL?")) return new Response("{}", { status: 404 });
  const day = Date.UTC(2026, 11, 24, 14, 30) / 1000;
  return new Response(JSON.stringify({ chart: { result: [{ timestamp: [day], indicators: { quote: [{ low: [95], high: [101] }] } }] } }), { status: 200 });
}) as typeof fetch;

function tx(symbol: string, shares: number, price: number, extra: Record<string, unknown> = {}): Record<string, any> {
  return { id: uuid(), type: "buy", symbol, shares, price, amount: Math.round(shares * price * 100) / 100, cashAfter: 1000, note: "", createdAt: iso(0), ...extra };
}
const edited = (t: Record<string, any>, price: number, shares = t.shares) => ({
  ...t,
  shares,
  price,
  amount: Math.round(shares * price * 100) / 100,
  edits: [...(t.edits ?? []), { at: iso(60), shares: t.shares, price: t.price, amount: t.amount }],
});
function logWith(...txs: Record<string, unknown>[]): LogDoc {
  const doc = emptyLog(NOW);
  appendRecords(doc, txs.map((t) => cleanRecord({ k: "tx", d: t })!), NOW);
  return doc;
}

describe("edit-check: the app's price rule, on the server", () => {
  beforeEach(() => {
    resetDayRangeCache();
    yahooCalls = 0;
  });

  it("uses the New York market date of the trade", () => {
    expect(nyMarketDate(iso(0))).toBe("2026-12-24");
    expect(nyMarketDate("2026-12-25T03:00:00.000Z")).toBe("2026-12-24"); // 10 PM New York on Dec 24
  });

  it("an edit inside that day's low–high passes; outside it is refused with the range", async () => {
    const t = tx("AAPL", 10, 100);
    const doc = logWith(t);
    expect(await checkTradeEdits([edited(t, 98)], doc, [], yahoo, NOW)).toEqual([]);
    const bad = await checkTradeEdits([edited(t, 110)], doc, [], yahoo, NOW);
    expect(bad).toEqual([{ txId: t.id, symbol: "AAPL", date: "2026-12-24", price: 110, low: 95, high: 101, source: "day-range" }]);
    expect(editProblemText(bad[0]!)).toContain("within that day's range for AAPL, $95.00 to $101.00");
    // A split after the trade scales the (split-adjusted) range back: 2-for-1 → $190–$202.
    const split = { id: uuid(), type: "split", symbol: "AAPL", shares: 10, ratio: 2, amount: 0, cashAfter: 0, createdAt: iso(120) };
    expect(await checkTradeEdits([edited(t, 200)], doc, [split], yahoo, NOW)).toEqual([]);
    expect(yahooCalls).toBe(1); // cached per symbol + day
  });

  it("no price data for that day (404) or the source down: ±20% of the ORIGINAL price", async () => {
    const t = tx("MSFT", 2, 300);
    const doc = logWith(t);
    expect(await checkTradeEdits([edited(t, 355)], doc, [], yahoo, NOW)).toEqual([]);
    expect((await checkTradeEdits([edited(t, 365)], doc, [], yahoo, NOW))[0]).toMatchObject({ source: "band", low: 240, high: 360 });
    const d = tx("DOWN", 1, 50);
    expect((await checkTradeEdits([edited(d, 61)], logWith(d), [], yahoo, NOW))[0]).toMatchObject({ source: "band", low: 40, high: 60 });
    // Repeated edits can't walk the band: the second edit is still measured from the original $300.
    const once = edited(t, 355);
    const doc2 = logWith(once);
    expect((await checkTradeEdits([edited(once, 400)], doc2, [], yahoo, NOW))[0]).toMatchObject({ low: 240, high: 360 });
  });

  it("a changed original, or a price changed without an edit record, is refused", async () => {
    const t = tx("AAPL", 10, 100);
    const doc = logWith(t);
    const forged = { ...edited(t, 98), edits: [{ at: iso(60), shares: 10, price: 150, amount: 1500 }] };
    expect((await checkTradeEdits([forged], doc, [], yahoo, NOW))[0]?.source).toBe("original");
    expect((await checkTradeEdits([{ ...t, price: 120, amount: 1200 }], doc, [], yahoo, NOW))[0]?.source).toBe("original");
    expect((await checkTradeEdits([{ ...t, shares: 99 }], doc, [], yahoo, NOW))[0]?.source).toBe("original");
  });

  it("trades already accepted, older copies, new trades and non-trades are never re-checked (no price lookups)", async () => {
    const t = tx("AAPL", 10, 100);
    const e = edited(t, 98);
    const doc = logWith(e);
    expect(await checkTradeEdits([e, t, tx("NVDA", 1, 1), { type: "deposit", amount: 5 }, null], doc, [], yahoo, NOW)).toEqual([]);
    expect(yahooCalls).toBe(0);
    // A trade edited before it ever synced is checked against its own recorded original.
    const offline = tx("AAPL", 5, 100);
    expect((await checkTradeEdits([edited(offline, 130)], emptyLog(NOW), [], yahoo, NOW))[0]?.source).toBe("day-range");
    expect(MAX_RANGE_LOOKUPS).toBeGreaterThan(5);
  });
});

describe("sync: a modified app can't save an out-of-range edit", () => {
  let mail = resendMock(yahoo);
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  function req(path: string, body?: unknown) {
    const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.78", Origin: PAGES };
    if (token) headers.Authorization = `Bearer ${token}`;
    return new Request(`https://api.test${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async function call(path: string, body?: unknown) {
    const res = await handle(req(path, body), env, ctx, mail.f, NOW);
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
  }
  function state(txs: Record<string, unknown>[], cash: number, holdings: Record<string, unknown>[], at: number): State {
    return {
      version: 8,
      profileName: "Pat",
      onboardedAt: iso(-10),
      profileSetupAt: iso(-10),
      cash,
      holdings,
      theses: [],
      transactions: txs,
      orders: [],
      snapshots: [],
      createdAt: iso(-10),
      updatedAt: iso(at),
    };
  }
  const payload = (s: State) => ({ schemaVersion: s.version, updatedAt: s.updatedAt, state: s });

  beforeEach(async () => {
    resetAccountLimiters();
    resetDayRangeCache();
    mail = resendMock(yahoo);
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, new FakeKV());
    token = "";
    await call("/auth/signup", { email: "edits@example.com", password: "a long passphrase" });
    token = (await call("/auth/verify", { email: "edits@example.com", code: mail.codeOf() })).body.token as string;
  });

  it("refuses a copy (422) and a log record holding an out-of-range edit; accepts an in-range one", async () => {
    const dep = { id: uuid(), type: "deposit", amount: 10_000, cashAfter: 10_000, note: "Starting balance", createdAt: iso(-10) };
    const b = tx("AAPL", 10, 100, { cashAfter: 9_000 });
    const h = { id: uuid(), symbol: "AAPL", name: "AAPL", shares: 10, avgCost: 100, createdAt: iso(0), updatedAt: iso(0) };
    const first = await call("/account/state", { payload: payload(state([dep, b], 9_000, [h], 1)), baseRevision: 0 });
    expect(first.status).toBe(200);

    const bad = edited(b, 130);
    const log = await call("/account/log", { records: [{ k: "tx", d: bad }] });
    expect(log.status).toBe(200);
    expect(log.body.accepted).toBe(0);
    expect(log.body.invalidEdits).toEqual([{ txId: b.id, symbol: "AAPL", date: "2026-12-24", price: 130, low: 95, high: 101, source: "day-range" }]);

    const refused = await call("/account/state", { payload: payload(state([dep, { ...bad, cashAfter: 8_700 }], 8_700, [{ ...h, avgCost: 130 }], 2)), baseRevision: first.body.revision });
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatch(/fill price has to be within that day's range for AAPL, \$95\.00 to \$101\.00/);
    expect(refused.body.invalidEdits[0].txId).toBe(b.id);
    const saved = await call("/account/state");
    expect(saved.body.payload.state.cash).toBe(9_000); // nothing changed

    const good = edited(b, 99);
    const ok = await call("/account/state", { payload: payload(state([dep, { ...good, cashAfter: 9_010 }], 9_010, [{ ...h, avgCost: 99 }], 3)), baseRevision: first.body.revision });
    expect(ok.status).toBe(200);
    // Saving the same copy again does no new price lookups.
    const calls = yahooCalls;
    const again = await call("/account/state", { payload: payload(state([dep, { ...good, cashAfter: 9_010 }], 9_010, [{ ...h, avgCost: 99 }], 4)), baseRevision: ok.body.revision });
    expect(again.status).toBe(200);
    expect(yahooCalls).toBe(calls);
  });
});

describe("v8 fields and realistic-mode costs on the server", () => {
  it("the trade log keeps fee, slippage and the order↔trade link, and refuses out-of-range costs", () => {
    const t = tx("AAPL", 1, 100.05, { fee: 1, slippagePct: 0.05, orderId: uuid() });
    expect(cleanRecord({ k: "tx", d: t })?.d).toMatchObject({ fee: 1, slippagePct: 0.05, orderId: t.orderId });
    expect(cleanRecord({ k: "tx", d: { ...t, fee: LIMITS.commissionMax + 1 } })).toBeNull();
    expect(cleanRecord({ k: "tx", d: { ...t, slippagePct: 2 } })).toBeNull();
    expect(cleanRecord({ k: "tx", d: { ...t, orderId: "../x" } })).toBeNull();
    const order = { id: uuid(), symbol: "AAPL", side: "buy", type: "limit", shares: 1, triggerPrice: 101, status: "filled", createdAt: iso(0), updatedAt: iso(1), filledAt: iso(1), fillPrice: 100, txId: t.id };
    expect(cleanRecord({ k: "order", d: order })?.d.txId).toBe(t.id);
  });

  it("the shared ledger charges the commission on buys (cost basis) and sales (proceeds)", () => {
    const make = (symbol: string) => ({ id: "h", name: symbol, createdAt: iso(0), updatedAt: iso(0) });
    const b = applyLedgerTx<Record<string, unknown>>(1000, [], { type: "buy", symbol: "AAPL", shares: 2, price: 100, amount: 200, fee: 1, createdAt: iso(0) }, make);
    expect(b).toMatchObject({ ok: true, cash: 799 });
    if (!b.ok) throw new Error("buy");
    expect(b.holdings[0]).toMatchObject({ costBasis: 201, avgCost: 100.5 });
    const s = applyLedgerTx<Record<string, unknown>>(b.cash, b.holdings, { type: "sell", symbol: "AAPL", shares: 2, price: 110, amount: 220, fee: 1, createdAt: iso(1) }, make);
    expect(s).toMatchObject({ ok: true, cash: 1018, realizedGain: 18 });
    // A commission bigger than a tiny sale must be covered by cash.
    expect(applyLedgerTx<Record<string, unknown>>(0, b.holdings, { type: "sell", symbol: "AAPL", shares: 0.001, price: 1, amount: 0, fee: 5, createdAt: iso(1) }, make)).toEqual({ ok: false, reason: "insufficient-cash" });
  });

  it("a logged trade with a commission merges into a copy that lacks it with the commission paid", () => {
    const dep = { id: uuid(), type: "deposit", amount: 1000, cashAfter: 1000, note: "Starting balance", createdAt: iso(-10) };
    const st: State = { version: 8, cash: 1000, holdings: [], transactions: [dep], orders: [], createdAt: iso(-10), updatedAt: iso(-10) };
    const doc = emptyLog(NOW);
    appendRecords(doc, [cleanRecord({ k: "tx", d: dep })!, cleanRecord({ k: "tx", d: tx("AAPL", 2, 100, { fee: 1, cashAfter: 799 }) })!], NOW);
    const merged = mergeLogIntoState(st, doc, NOW);
    expect(merged.changed).toBe(true);
    expect(merged.state.cash).toBe(799);
  });
});

describe("weekly recap: edited trades are noted", () => {
  it("counts this week's edited trades and says the numbers use the corrected values", () => {
    const at = new Date(NOW - 2 * 86_400_000).toISOString();
    const s = { transactions: [{ type: "buy", symbol: "AAPL", amount: 100, createdAt: at, edits: [{ at, shares: 1, price: 90, amount: 90 }] }, { type: "sell", symbol: "AAPL", amount: 120, realizedGain: 20, createdAt: at }], snapshots: [] };
    const r = buildRecap(s, undefined, { name: "Pat", email: "p@example.com" }, NOW);
    expect(r.editedTrades).toBe(1);
    const email = recapEmail("p@example.com", r, "https://api.test/unsub");
    expect(email.text).toContain("Includes 1 trade you edited after placing it; these numbers use the corrected values.");
    expect(email.html).toContain("Includes 1 trade you edited after placing it");
    const plain = buildRecap({ transactions: [s.transactions[1]] }, undefined, { name: "Pat", email: "p@example.com" }, NOW);
    expect(plain.editedTrades).toBe(0);
    expect(recapEmail("p@example.com", plain, "https://api.test/unsub").text).not.toContain("you edited");
  });
});
