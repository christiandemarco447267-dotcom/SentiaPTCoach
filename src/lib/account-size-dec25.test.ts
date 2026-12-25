// Dec 25, 2026: choose the starting account size (sign-up + Settings → Change account size, which
// keeps the previous run as a past run), the v6 → v7 upgrade, and fair percentage comparisons.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_SIZE_PRESETS,
  accountSizeLong,
  accountSizeShort,
  DEFAULT_ACCOUNT_SIZE,
  isValidAccountSize,
  parseAccountSize,
  starterPositions,
} from "./account-size";
import { fitPayload } from "./account-sync";
import { toCloudPayload } from "./cloud-sync";
import { periodReturns } from "./report-card";
import { trailingReturnPct } from "./benchmark";
import { buildMemberSummary, rankLeague } from "./leagues";
import { placeOrder } from "./orders";
import { archiveRun, changeAccountSize, chooseStartingSize, isUntouchedStart, resetWorkspace } from "./past-runs";
import { buy, createInitialState, deposit, exportStateJson, importStateJson, inferStartingSize, migrateUnknown, reviewTrade, saveProfile, sell, serializeState, parseStoredState, startFresh, startingSizeOf } from "./storage";
import { must } from "./test-must";
import { AppStateSchema, SCHEMA_VERSION, type AppState, type PerfSnapshot } from "./types";
import { LIMITS } from "./validation";

const positionsCost = (s: AppState) => s.holdings.reduce((sum, h) => sum + h.shares * h.avgCost, 0);
const round2 = (v: number) => Math.round(v * 100) / 100;
/** migrateUnknown's result, failing the test when it couldn't read the data. */
function up7(raw: unknown): AppState {
  const out = migrateUnknown(raw);
  assert.ok(out, "readable");
  return out;
}

// ---- choosing a size --------------------------------------------------------------------------

test("size presets are $1K–$1M and the custom amount takes whole dollars from $1,000 to $1,000,000", () => {
  assert.deepEqual([...ACCOUNT_SIZE_PRESETS], [1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 1_000_000]);
  assert.deepEqual(ACCOUNT_SIZE_PRESETS.map(accountSizeShort), ["$1K", "$5K", "$10K", "$25K", "$50K", "$100K", "$250K", "$1M"]);
  assert.equal(accountSizeLong(12_500), "$12,500");
  assert.ok(ACCOUNT_SIZE_PRESETS.every(isValidAccountSize));
  assert.ok((ACCOUNT_SIZE_PRESETS as readonly number[]).includes(DEFAULT_ACCOUNT_SIZE));
  for (const [raw, value] of [["15000", 15_000], ["$12,500", 12_500], [" 1,000 ", 1_000], ["1000000", 1_000_000], ["2500.00", 2_500]] as const) {
    assert.deepEqual(parseAccountSize(raw), { ok: true, value }, raw);
  }
  for (const [raw, msg] of [
    ["", /Enter an amount/],
    ["999", /smallest account is \$1,000/],
    ["1000001", /largest account is \$1,000,000/],
    ["12.50", /whole dollars/],
    ["abc", /numbers only/],
    ["1e5", /numbers only/],
    ["-5000", /numbers only/],
  ] as const) {
    const r = parseAccountSize(raw);
    assert.equal(r.ok, false, raw);
    if (!r.ok) assert.match(r.error, msg, raw);
  }
  assert.equal(isValidAccountSize(1_500.5), false);
  assert.equal(isValidAccountSize(999), false);
  assert.equal(LIMITS.minStartingSize, 1_000);
  assert.equal(LIMITS.maxStartingSize, 1_000_000);
});

test("every size starts at exactly that total: starter funds in whole shares, or cash only when they don't fit", () => {
  for (const size of [...ACCOUNT_SIZE_PRESETS, 1_234, 2_000, 4_999, 777_777]) {
    const s = createInitialState(size);
    assert.ok(AppStateSchema.safeParse(s).success, `${size}: valid`);
    assert.equal(s.startingSize, size);
    assert.equal(round2(s.cash + positionsCost(s)), size, `${size}: cash + positions = size`);
    const opening = must(s.transactions[0]);
    assert.equal(opening.type, "deposit");
    assert.equal(opening.amount, size);
    assert.equal(opening.note, "Starting balance");
    assert.ok(s.holdings.every((h) => Number.isInteger(h.shares) && h.shares >= 1), `${size}: whole shares`);
    assert.ok(s.cash >= size * 0.59, `${size}: most of it starts as cash`);
    assert.equal(s.theses.length, s.holdings.length, "each starter fund has its thesis");
    assert.equal(s.pastRuns.length, 0);
  }
  // $1,000 can't buy one share of all three (BND is $72.10 at 7%), so it is cash only.
  assert.deepEqual(starterPositions(1_000), []);
  const small = createInitialState(1_000);
  assert.equal(small.cash, 1_000);
  assert.equal(small.holdings.length, 0);
  assert.equal(createInitialState(5_000).holdings.length, 3);
  // Cash only on request (Change account size default).
  const cashOnly = createInitialState(100_000, { starter: false });
  assert.equal(cashOnly.cash, 100_000);
  assert.equal(cashOnly.holdings.length, 0);
  // The default new account is $50,000.
  assert.equal(createInitialState().startingSize, 50_000);
});

test("sign-up: picking a size re-seeds the untouched demo; once the user has traded it does nothing", () => {
  const s0 = createInitialState();
  assert.equal(isUntouchedStart(s0), true);
  const picked = chooseStartingSize({ ...s0, profileName: "Alex", watchlist: ["AAPL"] }, 10_000);
  assert.equal(picked.startingSize, 10_000);
  assert.equal(round2(picked.cash + positionsCost(picked)), 10_000);
  assert.equal(picked.profileName, "Alex");
  assert.deepEqual(picked.watchlist, ["AAPL"]);
  assert.equal(picked.createdAt, s0.createdAt);
  assert.notEqual(must(picked.transactions[0]).id, must(s0.transactions[0]).id, "a new opening deposit (new history)");
  // Profile setup saves after the size pick.
  const setUp = saveProfile(picked, { name: "Alex", experiences: ["new"] });
  assert.equal(setUp.startingSize, 10_000);
  // Same size again: unchanged.
  assert.equal(chooseStartingSize(picked, 10_000), picked);
  // After the user's own trade, sign-up sizing never wipes it.
  const traded = buy(picked, { symbol: "AAPL", shares: 1, price: 100 });
  assert.equal(isUntouchedStart(traded), false);
  assert.equal(chooseStartingSize(traded, 1_000_000), traded);
  assert.throws(() => chooseStartingSize(s0, 500), /\$1,000 to \$1,000,000/);
  assert.throws(() => chooseStartingSize(s0, 2_000_000), /\$1,000 to \$1,000,000/);
});

// ---- Change account size (Settings) -------------------------------------------------------------

function snaps(values: number[], spy: number[], start = Date.UTC(2026, 11, 1)): PerfSnapshot[] {
  return values.map((value, i) => ({ t: new Date(start + i * 86_400_000).toISOString(), value, spy: must(spy[i]), flow: 0, src: "live" as const }));
}

/** A run with real history: trades, a reviewed sell, a thesis, an open order, performance points and a report card. */
function usedAccount(): AppState {
  let s = createInitialState(25_000);
  s = saveProfile(s, { name: "Pat", experiences: ["some"] });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 200 }, "", { plan: { why: "Earnings", exit: "-10%", risk: 200 } });
  s = sell(s, { symbol: "AAPL", shares: 4, price: 220 });
  s = reviewTrade(s, must(s.transactions.at(-1)).id, { rating: 4, lesson: "Took profit per plan" });
  s = placeOrder(s, { symbol: "AAPL", side: "sell", type: "limit", shares: 2, triggerPrice: 250 });
  s = {
    ...s,
    watchlist: ["NVDA"],
    alerts: [{ id: "11111111-1111-4111-8111-111111111111", symbol: "NVDA", direction: "above", price: 200, status: "active", createdAt: s.createdAt }],
    badges: [{ id: "first-trade", earnedAt: s.createdAt }],
    leagues: ["ABCDEF"],
    snapshots: snaps([25_000, 25_500, 26_000], [500, 505, 510]),
    reports: [
      { week: "2026-12-14", grade: "B", score: 80, returnPct: 1.2, spyReturnPct: 1, trades: 2, best: null, worst: null, notes: [], tip: "Keep a plan.", tipSource: "coach", createdAt: s.createdAt },
    ],
  };
  assert.ok(AppStateSchema.safeParse(s).success, "fixture is a valid account");
  return s;
}

test("change size: the current run is kept as a past run and a new run starts at the new size", () => {
  const before = usedAccount();
  const after = changeAccountSize(before, 1_000_000, { endValue: 26_123.45 });
  assert.ok(AppStateSchema.safeParse(after).success);
  // New run: exactly the new size, in cash (default), nothing carried over from the old ledger.
  assert.equal(after.startingSize, 1_000_000);
  assert.equal(after.cash, 1_000_000);
  assert.equal(after.holdings.length, 0);
  assert.equal(after.transactions.length, 1);
  assert.equal(must(after.transactions[0]).amount, 1_000_000);
  assert.deepEqual([after.orders, after.snapshots, after.reports, after.theses], [[], [], [], []]);
  assert.equal(after.history.trimmed, 0);
  // Kept: profile, setup, settings, watchlist, alerts, badges, leagues, account creation.
  assert.equal(after.profileName, "Pat");
  assert.equal(after.profileSetupAt, before.profileSetupAt);
  assert.deepEqual(after.watchlist, ["NVDA"]);
  assert.equal(after.alerts.length, 1);
  assert.deepEqual(after.badges, before.badges);
  assert.deepEqual(after.leagues, ["ABCDEF"]);
  assert.equal(after.createdAt, before.createdAt);
  // Past run: trades, journal (plan + review), theses, performance and report cards — nothing deleted.
  assert.equal(after.pastRuns.length, 1);
  const run = must(after.pastRuns[0]);
  assert.equal(run.startingSize, 25_000);
  assert.equal(run.endValue, 26_123.45);
  assert.deepEqual(run.transactions.map((t) => t.id), before.transactions.map((t) => t.id));
  assert.ok(run.transactions.some((t) => t.plan?.why === "Earnings"));
  assert.ok(run.transactions.some((t) => t.review?.lesson === "Took profit per plan"));
  assert.deepEqual(run.theses.map((t) => t.id), before.theses.map((t) => t.id));
  assert.equal(run.snapshots.length, 3);
  assert.equal(run.reports.length, 1);
  assert.equal(run.trades, 2, "the user's own buy and sell (starter buys not counted)");
  assert.equal(run.realized, 80);
  assert.ok(run.holdings.some((h) => h.symbol === "AAPL" && h.shares === 6));
  // Time-weighted return from the run's own points, as a percentage.
  assert.equal(run.returnPct, 4);
  assert.equal(run.spyReturnPct, 2);
  assert.ok(run.startedAt <= run.endedAt);
  // Survives a save / load and a backup file round trip.
  assert.deepEqual(parseStoredState(serializeState(after)), after);
  assert.deepEqual(importStateJson(exportStateJson(after)).pastRuns, after.pastRuns);
});

test("change size: starter funds on request, invalid sizes refused, at most 5 past runs (oldest dropped)", () => {
  const withStarter = changeAccountSize(usedAccount(), 10_000, { starter: true });
  assert.equal(withStarter.holdings.length, 3);
  assert.equal(round2(withStarter.cash + positionsCost(withStarter)), 10_000);
  assert.equal(changeAccountSize(usedAccount(), 1_000, { starter: true }).holdings.length, 0, "too small for whole shares → cash");
  assert.throws(() => changeAccountSize(usedAccount(), 999), /\$1,000 to \$1,000,000/);
  assert.throws(() => changeAccountSize(usedAccount(), 1_000_000.5), /whole dollars/);

  let s = usedAccount();
  const sizes = [1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000];
  for (const size of sizes) s = changeAccountSize(s, size);
  assert.equal(s.pastRuns.length, LIMITS.maxPastRuns);
  assert.deepEqual(s.pastRuns.map((r) => r.startingSize), [5_000, 10_000, 25_000, 50_000, 100_000], "the oldest two runs dropped");
  assert.equal(s.startingSize, 250_000);
  assert.ok(AppStateSchema.safeParse(s).success);
});

test("past run return without performance points: simple return vs the starting size plus later deposits", () => {
  let s = createInitialState(10_000, { starter: false });
  s = deposit(s, 5_000);
  const run = archiveRun(s, 16_500);
  assert.equal(run.returnPct, 10, "16,500 on 15,000 put in");
  assert.equal(run.spyReturnPct, null);
  // Unknown value: positions at cost.
  const atCost = archiveRun(buy(s, { symbol: "AAPL", shares: 10, price: 100 }), null);
  assert.equal(atCost.endValue, 15_000);
  assert.equal(atCost.returnPct, 0);
});

test("a big run is archived within its caps (newest entries kept, rolled-off journal kept)", () => {
  let s = createInitialState(1_000_000, { starter: false });
  for (let i = 0; i < 700; i += 1) s = buy(s, { symbol: "AAPL", shares: 1, price: 100 }, "", i % 3 === 0 ? { plan: { why: `w${i}`, exit: "x", risk: 1 } } : undefined);
  const run = archiveRun(s, null);
  assert.equal(run.transactions.length, LIMITS.maxPastRunTransactions);
  assert.equal(must(run.transactions.at(-1)).id, must(s.transactions.at(-1)).id);
  assert.ok(run.journal.length > 0 && run.journal.every((t) => t.plan), "plans of entries past the cap stay in the journal");
  assert.ok(run.journal.length <= LIMITS.maxPastRunJournal);
  const after = changeAccountSize(s, 5_000);
  assert.ok(AppStateSchema.safeParse(after).success);
});

test("Start fresh records its amount as the starting size; older saves read it from the opening deposit", () => {
  const fresh = startFresh(createInitialState(), 47_000);
  assert.equal(fresh.startingSize, 47_000);
  assert.equal(startingSizeOf({ startingSize: null, transactions: fresh.transactions }), 47_000);
  assert.equal(inferStartingSize([]), null);
  assert.equal(inferStartingSize("nope"), null);
});

// ---- v6 → v7 upgrade ----------------------------------------------------------------------------

/** The same account as a v6 build saved it (no startingSize / pastRuns). */
function asV6(s: AppState): Record<string, unknown> {
  const raw = JSON.parse(serializeState(s)) as Record<string, unknown>;
  delete raw.startingSize;
  delete raw.pastRuns;
  return { ...raw, version: 6 };
}

test("upgrade v6 → v7: everything loads as saved; the starting size comes from the opening deposit", () => {
  let s = createInitialState(25_000);
  s = buy(s, { symbol: "AAPL", shares: 3, price: 200 });
  const v6 = asV6(s);
  const up = up7(v6);
  assert.equal(up.version, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 7);
  assert.equal(up.startingSize, 25_000);
  assert.deepEqual(up.pastRuns, []);
  assert.equal(up.cash, s.cash);
  assert.deepEqual(up.transactions, s.transactions);
  assert.deepEqual(up.holdings, s.holdings);
  // An old $25,000 + starter-holdings demo (the pre-Dec 25 seed) reads its real opening deposit.
  const legacy = { ...v6, transactions: [{ ...must(s.transactions[0]), amount: 41_396, cashAfter: 41_396 }, ...s.transactions.slice(1)] };
  assert.equal(up7(legacy).startingSize, 41_396);
  // A later Fresh start wins over the original demo deposit.
  const later = new Date(Date.parse(s.createdAt) + 60_000).toISOString();
  const freshDep = { id: "22222222-2222-4222-8222-222222222222", type: "deposit", amount: 47_000, cashAfter: 47_000, note: "Fresh start", createdAt: later };
  assert.equal(up7({ ...v6, transactions: [...(v6.transactions as unknown[]), freshDep] }).startingSize, 47_000);
  // Opening deposit rolled off the activity list: size unknown (null), still loads.
  const trimmed = up7({ ...v6, transactions: (v6.transactions as unknown[]).filter((t) => (t as { type: string }).type !== "deposit") });
  assert.equal(trimmed.startingSize, null);
  assert.equal(startingSizeOf(trimmed), null);
  // A v7 save from a newer build is not readable as v6 data by mistake, and garbage stays rejected.
  assert.equal(migrateUnknown({ ...v6, version: 8 }), null);
});

// ---- fair comparisons: everything is a percentage of the account's own size ----------------------

test("returns, report cards and league standings are percentages: a $1K and a $1M account with the same moves tie", () => {
  const spy = [500, 505, 510, 520];
  const small = snaps([1_000, 1_020, 1_050, 1_100], spy);
  const big = snaps([1_000_000, 1_020_000, 1_050_000, 1_100_000], spy);
  const now = Date.parse(must(small.at(-1)).t) + 1000;
  assert.equal(trailingReturnPct(small, now, 30), trailingReturnPct(big, now, 30));
  assert.deepEqual(periodReturns(small, Date.parse(must(small[0]).t), now), periodReturns(big, Date.parse(must(big[0]).t), now));
  const a = buildMemberSummary({ displayName: "Small", disciplineScore: 70, monthlyReturnPct: trailingReturnPct(small, now, 30) });
  const b = buildMemberSummary({ displayName: "Big", disciplineScore: 70, monthlyReturnPct: trailingReturnPct(big, now, 30) });
  assert.equal(a.monthlyReturnPct, b.monthlyReturnPct);
  const ranked = rankLeague([{ ...a, uid: "a" }, { ...b, uid: "b" }]);
  assert.equal(must(ranked[0]).rank, must(ranked[1]).rank, "same % → same rank, whatever the account size");
  assert.ok(!("value" in a) && !("cash" in a), "no dollar amounts are published to a league");
});

// ---- cloud save size: past runs are trimmed before anything else is lost ----------------------------

test("a save near the 1 MB limit thins past runs first, then drops the oldest ones", () => {
  let s = createInitialState(1_000_000, { starter: false });
  for (let i = 0; i < 400; i += 1) s = buy(s, { symbol: "AAPL", shares: 1, price: 100 }, "x".repeat(150));
  for (let r = 0; r < 5; r += 1) {
    s = changeAccountSize(s, 1_000_000);
    for (let i = 0; i < 400; i += 1) s = buy(s, { symbol: "MSFT", shares: 1, price: 100 }, "y".repeat(150));
  }
  const payload = toCloudPayload(s);
  const fit = fitPayload(payload, 600_000);
  assert.equal(fit.compacted, true);
  assert.ok(fit.bytes <= 600_000, `fits (${fit.bytes})`);
  assert.equal(fit.payload.state.transactions.length, s.transactions.length, "the current run's activity is untouched");
  assert.ok(fit.payload.state.pastRuns.length >= 1, "the newest past run is kept");
  assert.ok(AppStateSchema.safeParse(fit.payload.state).success);
});

test("Reset workspace: back to the demo at the current starting size, past runs kept", () => {
  let s = createInitialState(10_000, { starter: false });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 100 });
  s = changeAccountSize(s, 25_000);
  s = buy(s, { symbol: "MSFT", shares: 2, price: 200 });
  const r = resetWorkspace(s);
  assert.equal(r.startingSize, 25_000);
  const total = Math.round((r.cash + r.holdings.reduce((a, h) => a + h.shares * h.avgCost, 0)) * 100) / 100;
  assert.equal(total, 25_000, "cash + starter positions = the chosen size, not a fixed $50K");
  assert.equal(r.pastRuns.length, 1);
  assert.equal(must(r.pastRuns[0]).startingSize, 10_000);
  assert.equal(r.transactions.some((t) => t.symbol === "MSFT"), false, "current run cleared");
  assert.ok(AppStateSchema.safeParse(r).success);
  // A brand-new account with no past runs resets to its own size too.
  assert.equal(resetWorkspace(createInitialState(1_000)).startingSize, 1_000);
});
