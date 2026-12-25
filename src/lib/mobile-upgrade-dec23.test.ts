// Mobile upgrade safety (Dec 23, 2026; v7 added Dec 25, 2026). An app update must never lose what a phone already saved:
//   1. the workspace saved by every earlier format (schema v1–v7), under the current key and under each
//      pre-rebrand key, loads after the upgrade with its money, positions and history intact;
//   2. saved data this build can't read (corrupt, cut short, written by a newer build) is kept as a
//      backup, or left untouched when it can't be copied — never silently replaced;
//   3. every other saved item (session, pending email check, saved prices, coach chat, device copy of
//      an account, invite code, theme, price poller lease) loads, and bad values recover;
//   4. the native shells keep serving the app from the same origin (capacitor.config.ts), because the
//      saved data lives under that origin: a changed hostname or scheme would look like a fresh install.
import { test } from "node:test";
import assert from "node:assert/strict";
import config from "../../capacitor.config";
import { accountDeviceKeys, readPending, writePending } from "./account-sync";
import { coachHistoryKey, loadCoachHistory, parseStoredHistory, saveCoachHistory } from "./coach-history";
import { loadQuoteCache, QUOTE_CACHE_KEY, saveQuoteCache, type LiveSnapshot } from "./live-quotes";
import { NATIVE_APP_ORIGINS } from "./platform";
import { parseLease, POLLER_LEASE_KEY } from "./quote-feed";
import { PENDING_REF_KEY, pendingReferral, savePendingReferral } from "./referrals";
import { readPendingVerification, readStoredSession, SESSION_KEY, VERIFY_PENDING_KEY, writeStoredSession, type StoredSession } from "./sentia-accounts";
import {
  buy,
  createInitialState,
  importStateJson,
  LEGACY_STORAGE_KEYS,
  parseStoredState,
  readSavedState,
  recoverSavedState,
  serializeState,
  STORAGE_KEY,
  UNREADABLE_BACKUP_KEY,
} from "./storage";
import { parseThemePref } from "./theme";
import { SCHEMA_VERSION, type AppState } from "./types";

class MemStorage {
  m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.has(k) ? (this.m.get(k) as string) : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
const asStorage = (s: MemStorage) => s as unknown as Storage;

// ---- 1. every saved workspace format ------------------------------------------------------------

/** A workspace with real activity: a trade, a watchlist, an alert-free v6 profile with picks. */
function current(): AppState {
  let s = createInitialState();
  s = buy(s, { symbol: "AAPL", shares: 3, price: 200 }, "Earnings run-up", { mood: "calm", dayChange: 1.2 });
  return { ...s, profileName: "Pat", watchlist: ["MSFT", "NVDA"], profile: { ...s.profile, experiences: ["some"], focuses: ["growth"], goals: ["plan"] } } as AppState;
}

type Raw = Record<string, unknown>;
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const omit = (o: Raw, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** The same workspace as each older build wrote it (each step undoes one migration in storage.ts). */
function savedAs(version: 1 | 2 | 3 | 4 | 5 | 6 | 7, s: AppState): Raw {
  const v7 = clone(s) as unknown as Raw;
  if (version === 7) return v7;
  // v6 (before Dec 25, 2026): no chosen starting size and no past runs.
  const v6: Raw = { ...omit(v7, ["startingSize", "pastRuns"]), version: 6 };
  if (version === 6) return v6;
  const p = v6.profile as Raw;
  // v5: single experience / focus / goal instead of lists; no ledger history section yet.
  const v5: Raw = { ...omit(v6, ["history"]), version: 5, profile: { avatarColor: p.avatarColor, experience: (p.experiences as string[])[0] ?? null, focus: (p.focuses as string[])[0] ?? null, goal: (p.goals as string[])[0] ?? null } };
  if (version === 5) return v5;
  // v4: no goal, settings without the v5 switches, no reports / badges / dips.
  const v4: Raw = { ...omit(v5, ["reports", "badges", "dips"]), version: 4, profile: omit(v5.profile as Raw, ["goal"]), settings: { celebrations: false, haptics: true } };
  if (version === 4) return v4;
  // v3: no settings, achievements, Time Machine or leagues; no profile setup.
  const v3: Raw = { ...omit(v4, ["settings", "achievements", "replay", "replayHistory", "leagues", "profile", "profileSetupAt"]), version: 3 };
  if (version === 3) return v3;
  // v2: no watchlist, alerts, orders or snapshots.
  const v2: Raw = { ...omit(v3, ["watchlist", "alerts", "orders", "snapshots"]), version: 2 };
  if (version === 2) return v2;
  // v1: no transaction log; holdings without updatedAt, theses without conviction, plus fields since removed.
  return {
    ...omit(v2, ["transactions"]),
    version: 1,
    holdings: (v2.holdings as Raw[]).map((h) => omit(h, ["updatedAt"])),
    theses: (v2.theses as Raw[]).map((t) => omit(t, ["conviction"])),
    goals: [{ id: "g1", title: "Retire early" }],
    gamification: { xp: 120, streak: 3 },
  };
}

const VERSIONS = [1, 2, 3, 4, 5, 6, 7] as const;
const KEYS = [STORAGE_KEY, ...LEGACY_STORAGE_KEYS];

test("upgrade: a workspace saved by every earlier format, under the current key and each pre-rebrand key, loads intact", () => {
  const s = current();
  for (const version of VERSIONS) {
    for (const key of KEYS) {
      const device = new MemStorage();
      // Older builds pretty-printed the JSON; the current one too (serializeState). Both must load.
      device.setItem(key, version === 7 ? serializeState(s) : JSON.stringify(savedAs(version, s)));
      const raw = readSavedState(asStorage(device));
      assert.ok(raw, `v${version} under ${key} is found`);
      const { state, outcome } = recoverSavedState(raw, asStorage(device));
      assert.equal(outcome, "loaded", `v${version} under ${key} loads`);
      assert.equal(state.version, SCHEMA_VERSION);
      assert.equal(state.cash, s.cash, `v${version}: cash kept`);
      assert.deepEqual(state.holdings.map((h) => [h.symbol, h.shares, h.avgCost]), s.holdings.map((h) => [h.symbol, h.shares, h.avgCost]), `v${version}: positions kept`);
      assert.deepEqual(state.theses.map((t) => t.title), s.theses.map((t) => t.title), `v${version}: theses kept`);
      assert.equal(state.profileName, "Pat");
      if (version >= 2) assert.deepEqual(state.transactions.map((t) => t.id), s.transactions.map((t) => t.id), `v${version}: trade log kept`);
      if (version >= 3) assert.deepEqual(state.watchlist, ["MSFT", "NVDA"], `v${version}: watchlist kept`);
      if (version >= 4) assert.equal(state.settings.celebrations, version === 4 ? false : s.settings.celebrations, `v${version}: settings kept`);
      if (version >= 5) assert.deepEqual([state.profile.experiences, state.profile.focuses, state.profile.goals], [["some"], ["growth"], ["plan"]], `v${version}: setup answers kept`);
      // v7 (Dec 25, 2026): the starting size is kept, or read from the opening deposit on older saves.
      if (version >= 2) assert.equal(state.startingSize, s.startingSize, `v${version}: starting size`);
      assert.deepEqual(state.pastRuns, s.pastRuns, `v${version}: past runs`);
      assert.equal(device.getItem(UNREADABLE_BACKUP_KEY), null, "nothing was treated as unreadable");
      // The same file as a downloaded backup imports too.
      assert.equal(importStateJson(JSON.stringify(savedAs(version, s))).cash, s.cash);
    }
  }
});

test("upgrade: the current key wins over a pre-rebrand copy; the older keys are read in order", () => {
  const device = new MemStorage();
  const newer = current();
  const older = { ...current(), profileName: "Old" };
  device.setItem(LEGACY_STORAGE_KEYS[0]!, serializeState(older));
  device.setItem(STORAGE_KEY, serializeState(newer));
  assert.equal(parseStoredState(readSavedState(asStorage(device)))?.profileName, "Pat");
  device.removeItem(STORAGE_KEY);
  device.setItem(LEGACY_STORAGE_KEYS[1]!, serializeState({ ...older, profileName: "Oldest" }));
  assert.equal(parseStoredState(readSavedState(asStorage(device)))?.profileName, "Old");
  device.removeItem(LEGACY_STORAGE_KEYS[0]!);
  assert.equal(parseStoredState(readSavedState(asStorage(device)))?.profileName, "Oldest");
  device.clear();
  assert.equal(readSavedState(asStorage(device)), null);
  const { outcome } = recoverSavedState(null, asStorage(device));
  assert.equal(outcome, "empty", "a fresh install starts the demo");
});

test("upgrade: storage that throws (site data blocked) reads as nothing saved, never crashes", () => {
  const blocked = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("SecurityError");
    },
  } as unknown as Storage;
  assert.equal(readSavedState(blocked), null);
  assert.equal(readSavedState(null), null);
});

// ---- 2. unreadable saved data ------------------------------------------------------------------

test("unreadable saved data is backed up byte for byte before a fresh workspace replaces it", () => {
  const good = serializeState(current());
  const cases: [string, string][] = [
    ["corrupt JSON", "{not json"],
    ["cut short (storage filled mid-write)", good.slice(0, Math.floor(good.length / 2))],
    ["written by a newer build", JSON.stringify({ ...JSON.parse(good), version: SCHEMA_VERSION + 1 })],
    ["not a workspace", JSON.stringify({ hello: "world" })],
    ["an impossible value", JSON.stringify({ ...JSON.parse(good), cash: -5 })],
  ];
  for (const [what, raw] of cases) {
    const device = new MemStorage();
    device.setItem(STORAGE_KEY, raw);
    const { state, outcome } = recoverSavedState(readSavedState(asStorage(device)), asStorage(device));
    assert.equal(outcome, "backed-up", what);
    assert.equal(device.getItem(UNREADABLE_BACKUP_KEY), raw, `${what}: the exact bytes are kept`);
    assert.equal(device.getItem(STORAGE_KEY), raw, `${what}: the original is not touched by loading`);
    assert.equal(state.version, SCHEMA_VERSION, `${what}: a usable fresh workspace`);
  }
});

test("unreadable saved data that can't be backed up is reported as blocked (the app then never writes over it)", () => {
  const raw = "{broken";
  const full = new MemStorage();
  full.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  full.m.set(STORAGE_KEY, raw);
  assert.equal(recoverSavedState(raw, asStorage(full)).outcome, "blocked");
  assert.equal(full.getItem(STORAGE_KEY), raw);
  // A store that silently drops the write (some private modes) is caught by reading the copy back.
  const dropping = new MemStorage();
  dropping.setItem = () => undefined;
  assert.equal(recoverSavedState(raw, asStorage(dropping)).outcome, "blocked");
  assert.equal(recoverSavedState(raw, null).outcome, "blocked");
});

// ---- 3. every other saved item ---------------------------------------------------------------------

const TOKEN = "a".repeat(48);
const NOW = Date.parse("2026-12-23T18:00:00Z");
const session = (over: Partial<StoredSession> = {}): StoredSession => ({
  token: TOKEN,
  expiresAt: NOW + 86_400_000,
  remember: true,
  account: { id: "u1", email: "pat@example.com", name: "Pat", createdAt: "2026-11-01T00:00:00.000Z", hasPassword: true, providers: [], passkeys: [] },
  ...over,
});

test("saved session: a remembered session (also one saved before plans existed) loads; expired or corrupt ones are dropped", () => {
  const local = new MemStorage();
  const tab = new MemStorage();
  const stores = { local, session: tab };
  writeStoredSession(stores, session());
  assert.equal(readStoredSession(stores, NOW)?.account.id, "u1");
  // Older builds saved no plan / billing on the account: still a valid session (plan = free).
  const old = session();
  delete old.account.plan;
  delete old.account.billing;
  local.setItem(SESSION_KEY, JSON.stringify(old));
  assert.equal(readStoredSession(stores, NOW)?.account.email, "pat@example.com");
  // A tab-only session wins over a remembered one.
  tab.setItem(SESSION_KEY, JSON.stringify(session({ remember: false, account: { ...old.account, id: "u2" } })));
  assert.equal(readStoredSession(stores, NOW)?.account.id, "u2");
  tab.removeItem(SESSION_KEY);
  for (const bad of ["{oops", JSON.stringify(session({ expiresAt: NOW - 1 })), JSON.stringify({ ...session(), token: "short" })]) {
    local.setItem(SESSION_KEY, bad);
    assert.equal(readStoredSession(stores, NOW), null);
    assert.equal(local.getItem(SESSION_KEY), null, "a bad session is removed so it can't break the next start");
  }
});

test("saved 'check your email' step: loads while recent, dropped when old or corrupt", () => {
  const local = new MemStorage();
  const stores = { local, session: null };
  local.setItem(VERIFY_PENDING_KEY, JSON.stringify({ email: "pat@example.com", remember: true, resendAt: NOW - 1000 }));
  assert.equal(readPendingVerification(stores, NOW)?.email, "pat@example.com");
  local.setItem(VERIFY_PENDING_KEY, JSON.stringify({ email: "pat@example.com", resendAt: NOW - 2 * 86_400_000 }));
  assert.equal(readPendingVerification(stores, NOW), null);
  local.setItem(VERIFY_PENDING_KEY, "nope");
  assert.equal(readPendingVerification(stores, NOW), null);
});

test("saved prices: a save from before per-price times loads (labelled delayed); corrupt or unknown formats are ignored", () => {
  const device = new MemStorage();
  const snap: LiveSnapshot = {
    quotes: [{ symbol: "AAPL", price: 201, previousClose: 199, change: 2, changePercent: 1.005, asOf: new Date(NOW - 60_000).toISOString(), source: "live", provider: "finnhub" }],
    missing: [],
    marketState: "open",
    asOf: new Date(NOW - 60_000).toISOString(),
  } as unknown as LiveSnapshot;
  saveQuoteCache(snap, NOW - 60_000, asStorage(device));
  assert.equal(loadQuoteCache(NOW, asStorage(device))?.quotes[0]?.symbol, "AAPL");
  // Older saves had no `at` on each price.
  const body = JSON.parse(device.getItem(QUOTE_CACHE_KEY)!) as { quotes: Record<string, unknown>[] };
  body.quotes = body.quotes.map((q) => omit(q, ["at"]));
  device.setItem(QUOTE_CACHE_KEY, JSON.stringify(body));
  const loaded = loadQuoteCache(NOW, asStorage(device));
  assert.equal(loaded?.quotes[0]?.price, 201);
  assert.ok(loaded?.quotes.every((q) => q.source !== "live"), "saved prices are never shown as live");
  for (const bad of ["{x", JSON.stringify({ v: 2, quotes: [] }), JSON.stringify({ v: 1, savedAt: "yesterday", quotes: [] })]) {
    device.setItem(QUOTE_CACHE_KEY, bad);
    assert.equal(loadQuoteCache(NOW, asStorage(device)), null);
  }
});

test("saved coach chat: round-trips; corrupt or unknown formats load as an empty chat", () => {
  const device = new MemStorage();
  const ok = saveCoachHistory(device, "guest", [
    { id: 1, role: "user", text: "Should I buy more AAPL?" },
    { id: 2, role: "coach", text: "What does your plan say?", mode: "builtin" },
  ]);
  assert.ok(ok);
  assert.equal(loadCoachHistory(device, "guest").length, 2);
  for (const bad of ["{x", JSON.stringify({ v: 99, messages: "no" }), JSON.stringify([1, 2, 3])]) {
    device.setItem(coachHistoryKey("guest"), bad);
    assert.deepEqual(loadCoachHistory(device, "guest"), []);
  }
  assert.deepEqual(parseStoredHistory(null), []);
});

test("device copy of a signed-in account: older formats load; a corrupt copy is ignored (the cloud copy wins)", () => {
  const device = new MemStorage();
  const s = current();
  writePending(device, "u1", s);
  assert.equal(readPending(device, "u1")?.cash, s.cash);
  const pendingKey = accountDeviceKeys("u1")[0]!;
  for (const version of [3, 5] as const) {
    device.setItem(pendingKey, JSON.stringify(savedAs(version, s)));
    assert.equal(readPending(device, "u1")?.cash, s.cash, `v${version} device copy`);
  }
  device.setItem(pendingKey, "{broken");
  assert.equal(readPending(device, "u1"), null);
});

test("small saved settings: invite code, theme and the price poller lease recover from bad values", () => {
  const device = new MemStorage();
  assert.equal(savePendingReferral("abcd234", device, NOW), "ABCD234");
  assert.equal(pendingReferral(device, NOW), "ABCD234");
  device.setItem(PENDING_REF_KEY, "{bad");
  assert.equal(pendingReferral(device, NOW), null);
  for (const raw of ["light", "system", "dark"]) assert.equal(parseThemePref(raw), raw);
  for (const raw of [null, "", "solarized", "{}"]) assert.equal(parseThemePref(raw), "dark");
  assert.deepEqual(parseLease(JSON.stringify({ tab: "t1", until: 5 })), { tab: "t1", until: 5 });
  for (const raw of [null, "{", JSON.stringify({ tab: 1 })]) assert.equal(parseLease(raw), null);
  assert.equal(POLLER_LEASE_KEY.startsWith("sentia."), true);
});

// ---- 4. the native shells keep the same origin ----------------------------------------------------

test("capacitor.config.ts: the app is served from the bundled files at the same origin (server/hostname/scheme fixed)", () => {
  const c = config as typeof config & { server?: Record<string, unknown> };
  // No remote URL and no cleartext: the store app runs the bundled web build, never a live website.
  assert.equal(c.server?.url, undefined, "server.url must not be set");
  assert.equal(c.server?.cleartext, undefined, "server.cleartext must not be set");
  // Hostname and schemes decide the web origin, which owns localStorage / IndexedDB. Changing any of
  // them would make an updated app start empty (Android: https://localhost, iOS: capacitor://localhost).
  assert.equal(c.server?.hostname ?? "localhost", "localhost");
  assert.equal(c.server?.androidScheme ?? "https", "https");
  assert.equal(c.server?.iosScheme ?? "capacitor", "capacitor");
  const keys = Object.keys(c.server ?? {});
  assert.deepEqual(keys.filter((k) => !["hostname", "androidScheme", "iosScheme"].includes(k)), [], "no other server settings");
  assert.equal(c.webDir, "out");
  assert.equal(c.android?.allowMixedContent, false);
  assert.equal(c.android?.webContentsDebuggingEnabled, false);
  // Those origins are the ones the app and the Sentia API treat as the native apps.
  for (const origin of ["https://localhost", "capacitor://localhost"]) assert.ok((NATIVE_APP_ORIGINS as readonly string[]).includes(origin), origin);
});
