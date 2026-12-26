/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 23, 2026: F05 (two devices could both be told "saved") and the server half of F27 (saves of
// only the changed sections). Every account write now runs one at a time in the account's
// AccountVault Durable Object. These tests run the real Worker with an in-memory Durable Object
// namespace (one instance per account, with the storage calls the object uses) over a KV that
// behaves like the real one across locations: each location sees its own writes at once and other
// locations' writes a little later. Without the vault that reproduces the assessment's result
// (both devices confirmed, one edit lost); with it exactly one save is confirmed.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { readState } from "../src/account-state";
import { AccountVault, callVault, CHUNK_CHARS, GONE_RECHECK_MS, wipeVault, type VaultStorage } from "../src/account-vault";
import { applyPatch, parsePatch } from "../src/account-writes";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.UTC(2026, 11, 23, 18, 0, 0);
const iso = (m: number) => new Date(Date.UTC(2026, 11, 20, 15, 0, 0) + m * 60_000).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 1));

/**
 * KV as seen from several Cloudflare locations: one shared store (last write wins), plus each
 * location's own writes, which that location reads back at once even when another location wrote
 * the same key later (KV is eventually consistent; there is no compare-and-set).
 */
class GeoKV extends FakeKV {
  views = new Map<string, Map<string, string>>();
  view(location: string): KVNamespace {
    const own = this.views.get(location) ?? new Map<string, string>();
    this.views.set(location, own);
    const store = this.store;
    const count = () => (this.writes += 1);
    return {
      async get(key: string, type?: "json") {
        await tick();
        const v = own.get(key) ?? store.get(key) ?? null;
        return v !== null && type === "json" ? JSON.parse(v) : v;
      },
      async put(key: string, value: string) {
        await tick();
        own.set(key, value);
        count();
        store.set(key, value);
      },
      async delete(key: string) {
        own.delete(key);
        store.delete(key);
      },
      list: (o: any) => this.list(o),
    } as unknown as KVNamespace;
  }
}

/** Durable Object storage with the calls AccountVault makes (values structured-cloned like the real one). */
class FakeStorage implements VaultStorage {
  map = new Map<string, unknown>();
  async get(k: any): Promise<any> {
    await tick();
    if (Array.isArray(k)) return new Map(k.filter((x) => this.map.has(x)).map((x) => [x, structuredClone(this.map.get(x))]));
    return structuredClone(this.map.get(k));
  }
  async put(k: any, v?: unknown): Promise<void> {
    await tick();
    if (typeof k === "string") this.map.set(k, structuredClone(v));
    else for (const [key, val] of Object.entries(k)) this.map.set(key, structuredClone(val));
  }
  async delete(keys: string[]): Promise<number> {
    let n = 0;
    for (const k of keys) if (this.map.delete(k)) n += 1;
    return n;
  }
  async deleteAll(): Promise<void> {
    this.map.clear();
  }
}

function vaultNamespace(env: () => Env) {
  const instances = new Map<string, { vault: AccountVault; storage: FakeStorage }>();
  return {
    instances,
    /** Simulate the object being evicted and started again (memory gone, storage kept). */
    restart(name: string) {
      const inst = instances.get(name)!;
      inst.vault = new AccountVault({ storage: inst.storage }, env());
    },
    idFromName: (name: string) => name,
    get(id: unknown) {
      const name = String(id);
      let inst = instances.get(name);
      if (!inst) {
        const storage = new FakeStorage();
        inst = { vault: new AccountVault({ storage }, env()), storage };
        instances.set(name, inst);
      }
      const holder = inst;
      return { fetch: (input: string, init?: RequestInit) => holder.vault.fetch(new Request(input, init)) };
    },
  };
}

type World = { kv: GeoKV; phone: Env; laptop: Env; vaults: ReturnType<typeof vaultNamespace> | null };

/** Two devices reaching the API through different locations; the vault (when on) lives in a third. */
function world(withVault: boolean): World {
  const kv = new GeoKV();
  const vaultEnv = makeEnv({}, null);
  vaultEnv.SENTIA_KV = kv.view("vault");
  const vaults = withVault ? vaultNamespace(() => vaultEnv) : null;
  const mk = (loc: string) => {
    const env = makeEnv({}, null);
    env.SENTIA_KV = kv.view(loc);
    if (vaults) env.ACCOUNT_VAULT = vaults;
    return env;
  };
  return { kv, phone: mk("iad"), laptop: mk("ord"), vaults };
}

function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: PAGES, "CF-Connecting-IP": "198.51.100.7" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
async function call(env: Env, path: string, init: { body?: unknown; token?: string } = {}, now = NOW) {
  const res = await handle(req(path, init), env, ctx, fetch, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any>, bytes: init.body === undefined ? 0 : JSON.stringify(init.body).length };
}

async function signIn(w: World) {
  const kv = w.kv.view("auth");
  const env = makeEnv({}, null);
  env.SENTIA_KV = kv;
  const res = await signUpAndVerify(env, { email: "sam@example.com", password: "correct horse battery" }, { now: NOW });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, uid: res.body.account.id as string };
}

const copy = (name: string, minutes: number, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 6,
  updatedAt: iso(minutes),
  state: { version: 6, profileName: name, cash: 1000, holdings: [], transactions: [], createdAt: iso(0), updatedAt: iso(minutes), ...extra },
});

beforeEach(() => resetAccountLimiters());

async function twoDevicesSaveAtOnce(withVault: boolean) {
  const w = world(withVault);
  const me = await signIn(w);
  const first = await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Start", 1), baseRevision: 0 } });
  expect(first.status).toBe(200);
  // Both devices read revision 1, then save their own edit of the profile at the same moment.
  const [phone, laptop] = await Promise.all([
    call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Phone name", 2), baseRevision: 1 } }),
    call(w.laptop, "/account/state", { token: me.token, body: { payload: copy("Laptop name", 3), baseRevision: 1 } }),
  ]);
  const final = JSON.parse(w.kv.store.get(`acct:state:${me.uid}`)!);
  return { w, me, phone, laptop, final };
}

describe("F05: per-account save lock (AccountVault)", () => {
  it("without the vault (KV only) both devices can be told 'saved' while one edit is lost: the assessment's result", async () => {
    const { phone, laptop, final } = await twoDevicesSaveAtOnce(false);
    expect([phone.status, laptop.status]).toEqual([200, 200]);
    // Only one of the two confirmed names survived.
    expect(["Phone name", "Laptop name"]).toContain(final.payload.state.profileName);
  });

  it("with the vault exactly one save is confirmed; the other gets 409 with the winner's copy, and the winner is what's stored", async () => {
    const { w, me, phone, laptop, final } = await twoDevicesSaveAtOnce(true);
    const statuses = [phone.status, laptop.status].sort();
    expect(statuses).toEqual([200, 409]);
    const [winner, loser] = phone.status === 200 ? [phone, laptop] : [laptop, phone];
    const winnerName = winner === phone ? "Phone name" : "Laptop name";
    expect(final.revision).toBe(2);
    expect(final.payload.state.profileName).toBe(winnerName);
    expect(loser.body.conflict.revision).toBe(2);
    expect(loser.body.conflict.payload.state.profileName).toBe(winnerName);
    // The vault's own copy agrees with KV.
    const inVault = await callVault(w.phone, me.uid, "state", { body: JSON.stringify({ payload: copy("Late", 4), baseRevision: 1 }), now: NOW });
    expect(inVault!.status).toBe(409);
  });

  it("ten devices racing from the same revision: one confirmation, and the stored revision counts every confirmed save", async () => {
    const w = world(true);
    const me = await signIn(w);
    await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Start", 1), baseRevision: 0 } });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => call(i % 2 ? w.phone : w.laptop, "/account/state", { token: me.token, body: { payload: copy(`D${i}`, 10 + i), baseRevision: 1 } })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    expect(JSON.parse(w.kv.store.get(`acct:state:${me.uid}`)!).revision).toBe(2);
  });

  it("trade-log appends from two devices at once are both kept (they share the account's queue)", async () => {
    const w = world(true);
    const me = await signIn(w);
    const tx = (id: string, m: number) => ({ k: "tx", id, at: iso(m), d: { id, type: "deposit", amount: 10, cashAfter: 1010, createdAt: iso(m) } });
    const [a, b] = await Promise.all([
      call(w.phone, "/account/log", { token: me.token, body: { records: [tx("tx-phone", 5)] } }),
      call(w.laptop, "/account/log", { token: me.token, body: { records: [tx("tx-laptop", 6)] } }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const log = JSON.parse(w.kv.store.get(`acct:log:${me.uid}`)!);
    expect(log.records.map((r: any) => r.id).sort()).toEqual(["tx:tx-laptop", "tx:tx-phone"]);
  });

  it("an account saved before the vault existed (only in KV) carries over: its revision and trades are kept", async () => {
    const w = world(true);
    const me = await signIn(w);
    const old = { revision: 7, updatedAt: iso(1), savedAt: iso(1), payload: copy("Before Dec 23", 1) };
    w.kv.store.set(`acct:state:${me.uid}`, JSON.stringify(old));
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Stale device", 2), baseRevision: 6 } })).status).toBe(409);
    const ok = await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Next", 3), baseRevision: 7 } });
    expect(ok.status).toBe(200);
    expect(ok.body.revision).toBe(8);
    const read = await call(w.laptop, "/account/state", { token: me.token });
    expect(read.body.payload.state.profileName).toBe("Next");
  });

  it("large copies are stored in chunks and survive the object restarting; shrinking drops the extra chunks", async () => {
    const w = world(true);
    const me = await signIn(w);
    const long = "a".repeat(Math.floor(CHUNK_CHARS * 1.2));
    const big = copy("Big", 1, { notes: [long] });
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: big, baseRevision: 0 } })).status).toBe(200);
    const inst = w.vaults!.instances.get(me.uid)!;
    expect(inst.storage.map.get("state")).toBe(2);
    w.vaults!.restart(me.uid);
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Small", 2), baseRevision: 0 } })).body.conflict.payload.state.notes[0]).toBe(long);
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Small", 2), baseRevision: 1 } })).status).toBe(200);
    expect(inst.storage.map.get("state")).toBe(1);
    expect(inst.storage.map.has("state:1")).toBe(false);
  });

  it("deleting the account empties the vault and later writes are refused; an interrupted deletion recovers", async () => {
    const w = world(true);
    const me = await signIn(w);
    await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Mine", 1), baseRevision: 0 } });
    expect(await wipeVault(w.phone, me.uid, NOW)).toBe(true);
    const inst = w.vaults!.instances.get(me.uid)!;
    expect([...inst.storage.map.keys()]).toEqual(["meta"]);
    expect(JSON.stringify([...inst.storage.map.values()])).not.toContain("Mine");
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Again", 2), baseRevision: 1 } })).status).toBe(410);
    // The account still exists 20 minutes later (the deletion stopped after this step): saves work again.
    const later = await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Again", 2), baseRevision: 1 } }, NOW + GONE_RECHECK_MS + 60_000);
    expect(later.status).toBe(200);
  });

  it("the full /auth/delete flow wipes the vault before anything else", async () => {
    const w = world(true);
    const me = await signIn(w);
    await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Mine", 1), baseRevision: 0 } });
    const del = await call(w.phone, "/auth/delete", { token: me.token, body: { password: "correct horse battery" } });
    expect(del.status).toBe(200);
    const inst = w.vaults!.instances.get(me.uid)!;
    expect([...inst.storage.map.keys()]).toEqual(["meta"]);
    expect(w.kv.store.has(`acct:state:${me.uid}`)).toBe(false);
  });

  it("an admin restore written straight to KV is adopted after /resync confirms KV shows it", async () => {
    const w = world(true);
    const me = await signIn(w);
    await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Live", 1), baseRevision: 0 } });
    expect((await callVault(w.phone, me.uid, "resync", { body: JSON.stringify({ revision: 2 }), now: NOW }))!.status).toBe(409);
    w.kv.store.set(`acct:state:${me.uid}`, JSON.stringify({ revision: 2, updatedAt: iso(0), savedAt: iso(0), payload: copy("Restored", 0) }));
    // Until the restored copy reaches the vault's location, resync keeps saying "retry".
    expect((await callVault(w.phone, me.uid, "resync", { body: JSON.stringify({ revision: 2 }), now: NOW }))!.status).toBe(409);
    w.kv.views.get("vault")!.delete(`acct:state:${me.uid}`);
    const r = await callVault(w.phone, me.uid, "resync", { body: JSON.stringify({ revision: 2 }), now: NOW });
    expect(r!.status).toBe(200);
    const next = await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("After restore", 5), baseRevision: 2 } });
    expect(next.status).toBe(200);
    expect(next.body.revision).toBe(3);
  });
});

describe("vault routes", () => {
  it("the other-copy backup goes through the vault too, and /admin/account/resync needs the admin token", async () => {
    const w = world(true);
    const me = await signIn(w);
    const b = await call(w.phone, "/account/backup", { token: me.token, body: { payload: copy("Other", 1), reason: "older-device-copy" } });
    expect(b.status).toBe(200);
    expect((await call(w.laptop, "/account/backup", { token: me.token })).body.payload.state.profileName).toBe("Other");
    expect((await call(w.phone, "/admin/account/resync", { body: { uid: me.uid, revision: 1 } })).status).toBe(401);
    w.phone.ADMIN_TOKEN = "admin-token-for-tests-123";
    const r = await handle(
      new Request("https://api.test/admin/account/resync", { method: "POST", headers: { Authorization: "Bearer admin-token-for-tests-123", "Content-Type": "application/json" }, body: JSON.stringify({ uid: me.uid, revision: 1 }) }),
      w.phone,
      ctx,
      fetch,
      NOW,
    );
    expect(r.status).toBe(409); // nothing saved yet: KV doesn't show revision 1
  });

  it("an unreachable vault answers 503 (nothing confirmed), never a silent KV write", async () => {
    const w = world(true);
    const me = await signIn(w);
    w.phone.ACCOUNT_VAULT = { idFromName: (n: string) => n, get: () => ({ fetch: async () => Promise.reject(new Error("down")) }) };
    const res = await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("X", 1), baseRevision: 0 } });
    expect(res.status).toBe(503);
    expect(w.kv.store.has(`acct:state:${me.uid}`)).toBe(false);
  });
});

describe("F27: saving only the changed sections", () => {
  async function seeded() {
    const w = world(true);
    const me = await signIn(w);
    const theses = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, symbol: "AAPL", rationale: "Long note. ".repeat(400) }));
    const full = copy("Sam", 1, { theses, watchlist: ["AAPL"] });
    const saved = await call(w.phone, "/account/state", { token: me.token, body: { payload: full, baseRevision: 0 } });
    expect(saved.status).toBe(200);
    return { w, me, full, fullBytes: saved.bytes };
  }
  const lengthAfter = (state: Record<string, unknown>) => JSON.stringify(state).length;

  it("a one-field change sends a tiny patch and stores the same copy a whole save would", async () => {
    const { w, me, full, fullBytes } = await seeded();
    const next = { ...full.state, watchlist: ["AAPL", "MSFT"], updatedAt: iso(2) };
    const patch = { set: { watchlist: next.watchlist, updatedAt: next.updatedAt }, unset: [], length: lengthAfter(next) };
    const res = await call(w.phone, "/account/state", { token: me.token, body: { patch, baseRevision: 1 } });
    expect(res.status).toBe(200);
    expect(res.body.patched).toBe(true);
    expect(res.bytes).toBeLessThan(fullBytes / 100);
    const stored = JSON.parse(w.kv.store.get(`acct:state:${me.uid}`)!);
    expect(stored.revision).toBe(2);
    expect(JSON.stringify(stored.payload.state)).toBe(JSON.stringify(next));
    expect(stored.payload.updatedAt).toBe(iso(2));
  });

  it("a patch on a stale revision gets the usual 409 + current copy (the app then resolves with a whole save)", async () => {
    const { w, me, full } = await seeded();
    await call(w.laptop, "/account/state", { token: me.token, body: { payload: { ...full, state: { ...full.state, profileName: "Laptop", updatedAt: iso(3) } }, baseRevision: 1 } });
    const next = { ...full.state, profileName: "Phone", updatedAt: iso(2) };
    const res = await call(w.phone, "/account/state", { token: me.token, body: { patch: { set: { profileName: "Phone", updatedAt: iso(2) }, unset: [], length: lengthAfter(next) }, baseRevision: 1 } });
    expect(res.status).toBe(409);
    expect(res.body.conflict.payload.state.profileName).toBe("Laptop");
  });

  it("a patch that doesn't add up (length mismatch) or has no base copy is refused with needFull, never applied", async () => {
    const { w, me, full } = await seeded();
    const bad = await call(w.phone, "/account/state", { token: me.token, body: { patch: { set: { profileName: "X" }, unset: [], length: 5 }, baseRevision: 1 } });
    expect(bad.status).toBe(412);
    expect(bad.body.needFull).toBe(true);
    expect(JSON.parse(w.kv.store.get(`acct:state:${me.uid}`)!).payload.state.profileName).toBe(full.state.profileName);
    const w2 = world(true);
    const other = await signIn(w2);
    const none = await call(w2.phone, "/account/state", { token: other.token, body: { patch: { set: { a: 1 }, unset: [], length: 7 }, baseRevision: 0 } });
    expect(none.status).toBe(412);
  });

  it("removed sections, extras replacement and the KV-only path work too; whole-copy saves from older apps still work", async () => {
    const w = world(false);
    const me = await signIn(w);
    const full = { ...copy("Sam", 1, { replay: { day: 1 } }), extras: { coachHistory: { v: 1, messages: ["hi"] } } };
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: full, baseRevision: 0 } })).status).toBe(200);
    const next: Record<string, unknown> = { ...full.state, updatedAt: iso(2) };
    delete next.replay;
    const res = await call(w.phone, "/account/state", {
      token: me.token,
      body: { patch: { set: { updatedAt: iso(2) }, unset: ["replay"], extras: { coachHistory: { v: 1, messages: ["hi", "there"] } }, length: lengthAfter(next) }, baseRevision: 1 },
    });
    expect(res.status).toBe(200);
    const stored = (await readState(w.kv.view("iad"), me.uid))!;
    expect("replay" in stored.payload.state).toBe(false);
    expect((stored.payload.extras as any).coachHistory.messages).toEqual(["hi", "there"]);
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Old app", 3), baseRevision: 2 } })).status).toBe(200);
  });

  it("parsePatch / applyPatch reject malformed input", () => {
    expect(parsePatch(null)).toBeNull();
    expect(parsePatch({ set: [], length: 3 })).toBeNull();
    expect(parsePatch({ set: { "bad key": 1 }, length: 3 })).toBeNull();
    expect(parsePatch({ set: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i])), length: 3 })).toBeNull();
    const rec = { revision: 1, updatedAt: iso(1), savedAt: iso(1), payload: copy("A", 1) };
    expect(applyPatch(rec as any, { set: { version: "x" }, unset: [], length: JSON.stringify({ ...rec.payload.state, version: "x" }).length })).toBeNull();
  });
});

describe("Dec 25, 2026: a page load reads the vault, not a lagging KV copy", () => {
  it("a reload right after a save (KV at that location still serving the older copy) shows the save", async () => {
    const w = world(true);
    const me = await signIn(w);
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("First", 1), baseRevision: 0 } })).status).toBe(200);
    const stale = w.kv.store.get(`acct:state:${me.uid}`)!;
    expect((await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("Edited", 2), baseRevision: 1 } })).status).toBe(200);
    // The laptop's location still has revision 1 cached (KV edge cache, up to ~60 s).
    w.kv.views.get("ord")!.set(`acct:state:${me.uid}`, stale);
    const load = await call(w.laptop, "/account/state", { token: me.token });
    expect(load.body.revision).toBe(2);
    expect(load.body.payload.state.profileName).toBe("Edited");
    // Saving from what it loaded works (no false "newer copy" conflict).
    expect((await call(w.laptop, "/account/state", { token: me.token, body: { payload: copy("Next", 3), baseRevision: 2 } })).status).toBe(200);
  });

  it("the minute-by-minute quick check stays on KV; with no vault the load reads KV as before", async () => {
    const w = world(true);
    const me = await signIn(w);
    await call(w.phone, "/account/state", { token: me.token, body: { payload: copy("First", 1), baseRevision: 0 } });
    const reads = w.vaults!.instances.size;
    const poll = await call(w.laptop, "/account/state?known=1", { token: me.token });
    expect(poll.body.unchanged).toBe(true);
    expect(w.vaults!.instances.size).toBe(reads);
    const kvOnly = world(false);
    const me2 = await signIn(kvOnly);
    await call(kvOnly.phone, "/account/state", { token: me2.token, body: { payload: copy("KV", 1), baseRevision: 0 } });
    expect((await call(kvOnly.laptop, "/account/state", { token: me2.token })).body.payload.state.profileName).toBe("KV");
  });

  it("an account never saved still loads as new through the vault", async () => {
    const w = world(true);
    const me = await signIn(w);
    expect((await call(w.laptop, "/account/state", { token: me.token })).body).toEqual({ exists: false, revision: 0 });
  });
});
