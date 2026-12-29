/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 29, 2026: the app's one-time "Starter rebalance (20% guide)" sell of the old 25% starter VTI
// is a plain sell record: /account/log accepts it, /account/state saves it (and the achievements flag),
// a device missing it gets it merged back, the same record from two devices is kept once, and it
// doesn't make an untouched starter count as the user's own progress.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { cleanTx, STARTER_REBALANCE_NOTE } from "../src/trade-log";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 29, 21, 0, 0);
const iso = (minutes: number) => new Date(Date.UTC(2026, 11, 29, 15, 0, 0) + minutes * 60_000).toISOString();
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
type State = Record<string, any>;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** An old-style $50K starter: 50 VTI @ $245.50 (25%), plus VXUS/BND, untouched. */
function oldStarter(minutes = 0): State {
  const at = iso(minutes);
  const dep = { id: uuid(), type: "deposit", amount: 50_000, cashAfter: 50_000, note: "Starting balance", createdAt: at };
  let cash = 50_000;
  const lots: [string, number, number][] = [["VTI", 50, 245.5], ["VXUS", 68, 58.2], ["BND", 48, 72.1]];
  const txs: State[] = [dep];
  const holdings: State[] = [];
  for (const [symbol, shares, price] of lots) {
    const amount = r2(shares * price);
    cash = r2(cash - amount);
    txs.push({ id: uuid(), type: "buy", symbol, shares, price, amount, cashAfter: cash, note: "Opening position", createdAt: at });
    holdings.push({ id: uuid(), symbol, name: symbol, shares, avgCost: price, createdAt: at, updatedAt: at });
  }
  return {
    version: 8,
    profileName: "",
    onboardedAt: null,
    profileSetupAt: null,
    profile: { experiences: ["some"], focuses: [], avatarColor: "#0d9488", goals: [] },
    cash,
    holdings,
    theses: [],
    transactions: txs,
    watchlist: [],
    alerts: [],
    orders: [],
    snapshots: [],
    achievements: { disciplineMilestone: null },
    createdAt: at,
    updatedAt: at,
  };
}
/** The app's trim: sell 19 VTI at $362.76 with the rebalance note, record the decision. */
function trimmed(s: State, minutes: number, id = "00000000-0000-4000-8000-aaaaaaaaaaaa"): State {
  const shares = 19;
  const price = 362.76;
  const amount = r2(shares * price);
  const cash = r2(s.cash + amount);
  const at = iso(minutes);
  const tx = { id, type: "sell", symbol: "VTI", shares, price, amount, realizedGain: r2((price - 245.5) * shares), cashAfter: cash, note: STARTER_REBALANCE_NOTE, createdAt: at };
  return {
    ...s,
    cash,
    holdings: s.holdings.map((h: State) => (h.symbol === "VTI" ? { ...h, shares: h.shares - shares, updatedAt: at } : h)),
    transactions: [...s.transactions, tx],
    achievements: { ...s.achievements, starterTrim20: "trimmed" },
    updatedAt: at,
  };
}
const payload = (state: State) => ({ schemaVersion: state.version, updatedAt: state.updatedAt, state });

let mail = resendMock();
function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.51", Origin: PAGES };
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

describe("starter rebalance (20% guide) sync", () => {
  let env: ReturnType<typeof makeEnv>;
  let token: string;
  beforeEach(async () => {
    resetAccountLimiters();
    mail = resendMock();
    env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, new FakeKV());
    token = await signUp(env, "trim@example.com");
  });

  it("cleanTx keeps the rebalance sell as is (no fee, no edits)", () => {
    const tx = trimmed(oldStarter(), 5).transactions.at(-1);
    expect(cleanTx(tx)).toEqual(tx);
  });

  it("/account/log accepts the record (no invalid edits); /account/state saves it with the flag", async () => {
    const before = oldStarter();
    expect((await call(env, "/account/state", { token, body: { payload: payload(before), baseRevision: 0 } })).body.revision).toBe(1);
    const after = trimmed(before, 5);
    const log = await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: after.transactions.at(-1) }] } });
    expect(log.body).toMatchObject({ ok: true, accepted: 1 });
    expect(log.body.invalidEdits ?? []).toEqual([]);
    const saved = await call(env, "/account/state", { token, body: { payload: payload(after), baseRevision: 1 } });
    expect(saved.status).toBe(200);
    expect(saved.body.revision).toBe(2);
    const got = (await call(env, "/account/state", { token })).body.payload.state;
    expect(got.transactions.at(-1)).toMatchObject({ type: "sell", symbol: "VTI", shares: 19, note: STARTER_REBALANCE_NOTE });
    expect(got.holdings.find((h: State) => h.symbol === "VTI").shares).toBe(31);
    expect(got.achievements.starterTrim20).toBe("trimmed");
  });

  it("a device whose copy lacks the rebalance gets it merged back; the same record twice is kept once", async () => {
    const base = oldStarter();
    await call(env, "/account/state", { token, body: { payload: payload(base), baseRevision: 0 } });
    const a = trimmed(base, 5);
    // Device A's record reaches the log, its snapshot never lands.
    await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: a.transactions.at(-1) }] } });
    // Device B (old copy) adds a watchlist ticker and saves.
    const b = { ...base, watchlist: ["AAPL"], updatedAt: iso(10) };
    const saved = await call(env, "/account/state", { token, body: { payload: payload(b), baseRevision: 1 } });
    expect(saved.body).toMatchObject({ ok: true, merged: true });
    const st = saved.body.payload.state;
    expect(st.holdings.find((h: State) => h.symbol === "VTI").shares).toBe(31);
    expect(st.cash).toBe(r2(base.cash + 19 * 362.76));
    expect(st.transactions.filter((t: State) => t.note === STARTER_REBALANCE_NOTE)).toHaveLength(1);
    // Device B then runs the same trim (same derived id): nothing new, still one record.
    const again = await call(env, "/account/log", { token, body: { records: [{ k: "tx", d: a.transactions.at(-1) }] } });
    expect(again.body).toMatchObject({ ok: true, changed: 0 });
  });

  it("a trimmed but otherwise untouched starter is still not the user's own progress (a played demo may replace it)", async () => {
    await call(env, "/account/state", { token, body: { payload: payload(trimmed(oldStarter(), 5)), baseRevision: 0 } });
    const played = oldStarter(30);
    played.transactions.push({ id: uuid(), type: "buy", symbol: "TSLA", shares: 1, price: 400, amount: 400, cashAfter: r2(played.cash - 400), note: "", createdAt: iso(35) });
    played.cash = r2(played.cash - 400);
    played.holdings.push({ id: uuid(), symbol: "TSLA", name: "TSLA", shares: 1, avgCost: 400, createdAt: iso(35), updatedAt: iso(35) });
    played.updatedAt = iso(36);
    expect((await call(env, "/account/state", { token, body: { payload: payload(played), baseRevision: 1 } })).body).toMatchObject({ ok: true, revision: 2 });
  });
});
