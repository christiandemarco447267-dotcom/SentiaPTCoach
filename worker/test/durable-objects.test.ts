/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 23, 2026 assessment fixes: F50 (two simultaneous joins could leave a member out) and F24 (two
// simultaneous page-view reports were counted as one). Both read-modify-writes now run one at a time
// inside a Durable Object; these tests run the same Worker with a faithful in-memory stand-in for the
// Durable Object namespace (one instance per name, its own storage), and without it to show the race.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { getUser, putUser } from "../src/auth";
import { LeagueRoom, readLeague, resetLeagueLimiters } from "../src/leagues";
import { DayTally, readStats, recordBatch } from "../src/events";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("Wed 2026-12-23 3:00 PM EST (UTC-05:00)");
const SUMMARY = { displayName: "Member", disciplineScore: 60, monthlyReturnPct: 1.5 };

/** KV whose reads and writes each take a turn of the event loop, like the real network calls. */
class SlowKV extends FakeKV {
  async get(key: string, type?: "json") {
    await new Promise((r) => setTimeout(r, 1));
    return super.get(key, type);
  }
  async put(key: string, value: string) {
    await new Promise((r) => setTimeout(r, 1));
    return super.put(key, value);
  }
}

/** In-memory Durable Object namespace: idFromName → one instance per name, each with its own storage. */
function fakeNamespace<T extends { fetch(r: Request): Promise<Response>; alarm?: () => Promise<void> }>(make: (state: any) => T) {
  const instances = new Map<string, { obj: T; storage: Map<string, unknown>; alarm: number | null }>();
  return {
    instances,
    idFromName: (name: string) => name,
    get(id: unknown) {
      const name = String(id);
      let inst = instances.get(name);
      if (!inst) {
        const storage = new Map<string, unknown>();
        const holder = { obj: null as unknown as T, storage, alarm: null as number | null };
        const state = {
          storage: {
            get: async (k: string) => structuredClone(storage.get(k)),
            put: async (k: string, v: unknown) => void storage.set(k, structuredClone(v)),
            setAlarm: async (at: number) => void (holder.alarm = at),
            getAlarm: async () => holder.alarm,
          },
        };
        holder.obj = make(state);
        instances.set(name, holder);
        inst = holder;
      }
      const obj = inst.obj;
      return { fetch: (input: string, init?: RequestInit) => obj.fetch(new Request(input, init)) };
    },
  };
}

function req(path: string, init: { body?: unknown; token?: string; method?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: PAGES, "CF-Connecting-IP": "198.51.100.40" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
async function call(env: Env, path: string, init: Parameters<typeof req>[1] = {}, now = NOW) {
  const res = await handle(req(path, init), env, ctx, fetch, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}
async function account(env: Env, email: string, elite = false) {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery" }, { now: NOW, ip: `198.51.100.${email.length + 50}` });
  expect(res.status).toBe(200);
  const uid = res.body.account.id as string;
  if (elite) {
    const kv = env.SENTIA_KV as KVNamespace;
    const user = (await getUser(kv, uid))!;
    user.billing = { plan: "elite", status: "active", updatedAt: NOW, currentPeriodEnd: NOW + 30 * 86_400_000 };
    await putUser(kv, user);
  }
  return { token: res.body.token as string, uid };
}

beforeEach(() => {
  resetAccountLimiters();
  resetLeagueLimiters();
});

async function leagueWithTwoJoiners(withRooms: boolean) {
  const kv = new SlowKV();
  const env = makeEnv({}, kv);
  if (withRooms) env.LEAGUE_ROOMS = fakeNamespace((state) => new LeagueRoom(state, env));
  const owner = await account(env, "owner@example.com", true);
  const a = await account(env, "ann@example.com");
  const b = await account(env, "bob@example.com");
  const created = await call(env, "/leagues/create", { token: owner.token, body: { name: "Desk", summary: SUMMARY } });
  expect(created.status).toBe(201);
  const code = created.body.league.code as string;
  // Both join at the same moment: each request reads the same starting roster.
  const [ja, jb] = await Promise.all([
    call(env, "/leagues/join", { token: a.token, body: { code, summary: { ...SUMMARY, displayName: "Ann" } } }),
    call(env, "/leagues/join", { token: b.token, body: { code, summary: { ...SUMMARY, displayName: "Bob" } } }),
  ]);
  expect(ja.status).toBe(200);
  expect(jb.status).toBe(200);
  return { kv, env, code, owner, a, b };
}

describe("F50: simultaneous joins", () => {
  it("without serialization (the old path) one of two successful joins is lost: the race the assessment found", async () => {
    const { kv, code } = await leagueWithTwoJoiners(false);
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members)).toHaveLength(2);
  });

  it("with the league's Durable Object both joiners stay on the roster, in DO storage and in KV", async () => {
    const { kv, env, code, owner, a, b } = await leagueWithTwoJoiners(true);
    const members = Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members).sort();
    expect(members).toEqual([owner.uid, a.uid, b.uid].sort());
    const board = await call(env, `/leagues?codes=${code}`, { token: a.token });
    expect(board.body.leagues[0].members).toHaveLength(3);
    // Publish + leave go through the same lock.
    const left = await Promise.all([call(env, "/leagues/leave", { token: a.token, body: { code } }), call(env, "/leagues/leave", { token: b.token, body: { code } })]);
    expect(left.map((r) => r.status)).toEqual([200, 200]);
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members)).toEqual([owner.uid]);
  });

  it("a league made before the change (only in KV) is picked up by its Durable Object on first use", async () => {
    const kv = new SlowKV();
    const env = makeEnv({}, kv);
    const a = await account(env, "ann@example.com");
    kv.store.set("lg:K7Q2MX", JSON.stringify({ v: 1, name: "Old", createdBy: "u_old", createdAt: NOW - 86_400_000, members: { u_old: { ...SUMMARY, joinedAt: NOW - 86_400_000, updatedAt: NOW - 86_400_000 } } }));
    env.LEAGUE_ROOMS = fakeNamespace((state) => new LeagueRoom(state, env));
    const j = await call(env, "/leagues/join", { token: a.token, body: { code: "K7Q2MX", summary: SUMMARY } });
    expect(j.status).toBe(200);
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, "K7Q2MX"))!.members).sort()).toEqual([a.uid, "u_old"].sort());
  });
});

describe("F24: simultaneous page-view reports", () => {
  const view = { events: { page_view: 1 }, pages: { "/app": 1 } };

  it("without the day's tally (old path) two simultaneous reports count as one", async () => {
    const env = makeEnv({}, new SlowKV());
    await Promise.all([recordBatch(env, view, NOW), recordBatch(env, view, NOW)]);
    expect((await readStats(env, 1, NOW))[0]!.events.page_view).toBe(1);
  });

  it("with the day's Durable Object every report counts, and the total reaches KV on the flush", async () => {
    const kv = new SlowKV();
    const env = makeEnv({}, kv);
    // A count recorded by the previous Worker version earlier today is kept.
    kv.store.set("ev:2026-12-23", JSON.stringify({ day: "2026-12-23", events: { page_view: 5 }, pages: { "/app": 5 } }));
    const ns = fakeNamespace((state) => new DayTally(state, env));
    env.DAY_TALLY = ns;
    await Promise.all(Array.from({ length: 10 }, () => recordBatch(env, view, NOW)));
    expect((await readStats(env, 1, NOW))[0]!.events.page_view).toBe(15);
    const inst = ns.instances.get("2026-12-23")!;
    expect(inst.alarm).not.toBeNull();
    await inst.obj.alarm();
    expect(JSON.parse(kv.store.get("ev:2026-12-23")!).events.page_view).toBe(15);
    // The /event route uses it too.
    const res = await handle(req("/event", { body: { events: [{ name: "page_view", page: "/app" }] } }), env, ctx, fetch, NOW);
    expect(res.status).toBe(204);
    expect((await readStats(env, 1, NOW))[0]!.events.page_view).toBe(16);
  });
});
