// Regression tests for the Dec 20, 2026 reports:
//  1) "The account doesn't save. Every time I log in it makes me set up a fresh one."
//     A signed-out phone opened a fresh demo, asked for setup again, and on sign-in that newer
//     demo replaced the account's saved progress (trades included).
//  2) "The % market statistic doesn't update": holdings only showed gain vs. cost, which is 0%
//     for a position bought at the current price or over a weekend; the day change was never shown.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { decideInitialState, hasOwnProgress, hasOwnTrades } from "./account-sync";
import { fromCloudPayload, toCloudPayload } from "./cloud-sync";
import { summarizePortfolio } from "./portfolio";
import { hasKnownAccount, KNOWN_ACCOUNT_KEY } from "./sentia-accounts";
import { buy, createInitialState, saveProfile, startFresh } from "./storage";
import type { AppState, Quote } from "./types";
import { must } from "./test-must";

const root = path.resolve(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(root, ...p), "utf8");
const at = (s: AppState, iso: string): AppState => ({ ...s, updatedAt: iso });

/** An account the user set up and traded in (like his Dec 19 account). */
function tradedAccount(): AppState {
  let s = createInitialState();
  s = saveProfile(s, { name: "Christian" });
  s = startFresh(s, 47_000);
  s = buy(s, { symbol: "MSFT", shares: 17, price: 452.15 });
  s = buy(s, { symbol: "AAPL", shares: 10, price: 337.76 });
  return at(s, "2026-12-20T00:10:00.000Z");
}

/** What a signed-out phone makes: a fresh demo the user just walked through setup on. */
function freshlySetUpDemo(): AppState {
  return at(saveProfile(createInitialState(), { name: "Christian" }), "2026-12-21T15:00:00.000Z");
}

test("a newer, freshly set-up demo never replaces an account that has the user's trades", () => {
  const cloud = tradedAccount();
  const guest = freshlySetUpDemo();
  const d = decideInitialState({ cloud, pending: null, guest, fresh: createInitialState });
  assert.equal(d.state, cloud, "the account's own copy loads");
  assert.equal(d.source, "cloud");
  assert.equal(d.push, false, "nothing is written over the account");
  assert.equal(d.carriedGuest, false, "the demo stays demo data on the device");
  assert.equal(d.backup, null, "a demo with no trades of its own doesn't take the backup slot");
  assert.equal(d.state?.transactions.filter((t) => t.type === "buy").length, 2);
});

test("an account that was only set up (no trades yet) is also kept over a newer demo", () => {
  const cloud = at(saveProfile(createInitialState(), { name: "Christian" }), "2026-12-19T23:48:00.000Z");
  const d = decideInitialState({ cloud, pending: null, guest: freshlySetUpDemo(), fresh: createInitialState });
  assert.equal(d.state, cloud);
  assert.equal(d.push, false);
});

test("demo trades made while signed out are kept in the backup slot, not lost and not merged over the account", () => {
  const cloud = tradedAccount();
  const guest = at(buy(freshlySetUpDemo(), { symbol: "NVDA", shares: 1, price: 141.22 }), "2026-12-21T16:00:00.000Z");
  const d = decideInitialState({ cloud, pending: null, guest, fresh: createInitialState });
  assert.equal(d.state, cloud);
  assert.equal(d.backup, guest);
});

test("first sign-in to an empty or never-used account still brings the demo in", () => {
  const guest = freshlySetUpDemo();
  assert.equal(decideInitialState({ cloud: null, pending: null, guest, fresh: createInitialState }).state, guest);
  const untouched = at(createInitialState(), "2026-12-18T15:05:00.000Z");
  const d = decideInitialState({ cloud: untouched, pending: null, guest, fresh: createInitialState });
  assert.equal(d.state, guest);
  assert.equal(d.carriedGuest, true);
});

test("this account's own unsaved device edits still win over its older cloud copy", () => {
  const cloud = tradedAccount();
  const pending = at(buy(cloud, { symbol: "GOOGL", shares: 11, price: 282.49 }), "2026-12-20T00:20:00.000Z");
  const d = decideInitialState({ cloud, pending, guest: freshlySetUpDemo(), fresh: createInitialState });
  assert.equal(d.state, pending);
  assert.equal(d.push, true);
});

test("progress detection: starter seed is not progress; setup, fresh start and own trades are", () => {
  const seed = createInitialState();
  assert.equal(hasOwnProgress(seed), false);
  assert.equal(hasOwnTrades(seed), false);
  assert.equal(hasOwnProgress(saveProfile(seed, { name: "A" })), true);
  assert.equal(hasOwnProgress(startFresh(seed, 1000)), true);
  assert.equal(hasOwnTrades(tradedAccount()), true);
});

test("a saved account survives the round trip through the cloud payload (no silent reset on parse)", () => {
  const s = tradedAccount();
  const back = fromCloudPayload(JSON.parse(JSON.stringify(toCloudPayload(s))));
  assert.ok(back, "the saved copy parses");
  assert.equal(back?.holdings.length, 2);
  assert.equal(back?.profileSetupAt, s.profileSetupAt);
});

test("a device that has used an account is recognized while signed out", () => {
  const store = new Map<string, string>();
  const kv = {
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  assert.equal(hasKnownAccount(kv), false);
  store.set("sentia.passkey-device.u_abc", "cred");
  assert.equal(hasKnownAccount(kv), true, "older sign-ins are recognized by their passkey");
  store.clear();
  store.set(KNOWN_ACCOUNT_KEY, "1");
  assert.equal(hasKnownAccount(kv), true);
});

test("signed-out devices that used an account get a sign-in prompt, and Remember me starts on", () => {
  const gate = read("src", "components", "auth", "auth-gate.tsx");
  assert.match(gate, /!guest && hasKnownAccount\(\)\) return <SignedOutScreen/);
  const forms = read("src", "components", "auth", "sentia-auth-forms.tsx") + read("src", "components", "auth", "sentia-verify.tsx");
  assert.doesNotMatch(forms, /const \[remember, setRemember\] = useState\(false\)/);
  assert.match(read("src", "lib", "sentia-accounts.ts"), /markKnownAccount\(browserStores\(\)\.local\);/);
});

// ---- Bug 2: % change ------------------------------------------------------------------------

const q = (symbol: string, price: number, previousClose: number): Quote => ({
  symbol,
  price,
  previousClose,
  change: Math.round((price - previousClose) * 100) / 100,
  changePercent: Math.round(((price - previousClose) / previousClose) * 10000) / 100,
  source: "live",
  asOf: "2026-12-18T21:00:00.000Z",
});

test("weekend: a position bought at Friday's close shows 0% total but Friday's day change", () => {
  const s = tradedAccount(); // bought at 452.15 / 337.76 = Friday's closes
  const sum = summarizePortfolio(s, [q("MSFT", 452.15, 439.2), q("AAPL", 337.76, 328.73)]);
  const msft = sum.holdings.find((h) => h.symbol === "MSFT");
  assert.equal(msft?.gainPercent, 0);
  assert.equal(msft?.dayChangePercent, 2.95);
  assert.ok(Math.abs((msft?.dayChange ?? 0) - 17 * 12.95) < 0.01);
  assert.ok(sum.dayChange > 0);
  const prev = 17 * 439.2 + 10 * 328.73;
  assert.ok(Math.abs(sum.dayChangePercent - (sum.dayChange / prev) * 100) < 1e-9);
});

test("open market: day and total % move with the live price", () => {
  const s = tradedAccount();
  const sum = summarizePortfolio(s, [q("MSFT", 460, 452.15), q("AAPL", 330, 337.76)]);
  const msft = sum.holdings.find((h) => h.symbol === "MSFT");
  const aapl = sum.holdings.find((h) => h.symbol === "AAPL");
  assert.ok((msft?.gainPercent ?? 0) > 1.7 && (msft?.dayChangePercent ?? 0) > 1.7);
  assert.ok((aapl?.gainPercent ?? 0) < 0 && (aapl?.dayChangePercent ?? 0) < 0);
});

test("no quote: no made-up day change", () => {
  const sum = summarizePortfolio(tradedAccount(), []);
  assert.ok(sum.holdings.every((h) => h.dayChange === 0 && h.dayChangePercent === 0 && !h.hasQuote));
  assert.equal(sum.dayChangePercent, 0);
});

test("dashboard and portfolio show the day change next to the total %", () => {
  const dash = read("src", "components", "dashboard-home.tsx");
  assert.match(dash, /formatPercent\(h\.dayChangePercent, true\)\} day/);
  assert.match(dash, /"Today" : "Last session"/);
  assert.match(read("src", "components", "portfolio-view.tsx"), /formatPercent\(holding\.dayChangePercent, true\)\} day/);
});

// ---- Found while reproducing: price ticks looped for a holding in a dip ------------------------

test("dip tracking is idempotent: the same price never rewrites the state again", async () => {
  const { trackDips } = await import("./challenges");
  const s = tradedAccount(); // AAPL bought at 337.76
  const quotes = [q("MSFT", 452.15, 439.2), q("AAPL", 214.31, 220)]; // AAPL −36.5502…%
  const first = trackDips(s, quotes, Date.parse("2026-12-21T15:00:00Z"));
  assert.equal(first.state.dips.length, 1);
  assert.equal(must(first.state.dips[0]).dipPct, -36.55);
  const again = trackDips(first.state, quotes, Date.parse("2026-12-21T15:00:15Z"));
  assert.equal(again.state, first.state, "no new state for an unchanged price (else the tick effect loops: React #185)");
  const deeper = trackDips(first.state, [q("MSFT", 452.15, 439.2), q("AAPL", 200, 220)]);
  assert.ok(must(deeper.state.dips[0]).dipPct < -36.55);
});
