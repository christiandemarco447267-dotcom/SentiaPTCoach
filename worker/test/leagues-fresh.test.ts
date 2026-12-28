/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 28, 2026 live Leagues smoke test: a friend who joined with a code seconds after the league was
// created got "No league found with that code." The join route checked Workers KV first, and KV can
// lag a write by up to ~60 s (a lookup that found nothing is cached too). Joins and boards now ask the
// league's Durable Object when KV shows no league or doesn't list the member yet.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { getUser, putUser } from "../src/auth";
import { LeagueRoom, readLeague, resetLeagueLimiters } from "../src/leagues";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("Mon 2026-12-28 10:30 AM EST (UTC-05:00)");
const SUMMARY = { displayName: "Member", disciplineScore: 60, monthlyReturnPct: 1.5 };

/** KV where league writes aren't visible to readers until settle(), like a busy edge cache. */
class LaggyKV extends FakeKV {
  pending = new Map<string, string>();
  async put(key: string, value: string, opts?: unknown) {
    if (key.startsWith("lg:")) {
      this.pending.set(key, value);
      return;
    }
    return (super.put as any)(key, value, opts);
  }
  settle() {
    for (const [k, v] of this.pending) this.store.set(k, v as any);
    this.pending.clear();
  }
}

function fakeNamespace(make: (state: any) => LeagueRoom) {
  const instances = new Map<string, LeagueRoom>();
  return {
    idFromName: (name: string) => name,
    get(id: unknown) {
      const name = String(id);
      let obj = instances.get(name);
      if (!obj) {
        const storage = new Map<string, unknown>();
        obj = make({ storage: { get: async (k: string) => structuredClone(storage.get(k)), put: async (k: string, v: unknown) => void storage.set(k, structuredClone(v)) } });
        instances.set(name, obj);
      }
      const o = obj;
      return { fetch: (input: string, init?: RequestInit) => o.fetch(new Request(input, init)) };
    },
  };
}

function req(path: string, init: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: PAGES, "CF-Connecting-IP": "198.51.100.77" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
async function call(env: Env, path: string, init: Parameters<typeof req>[1] = {}) {
  const res = await handle(req(path, init), env, ctx, fetch, NOW);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}
async function account(env: Env, email: string, elite = false) {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery" }, { now: NOW, ip: `198.51.100.${email.length + 90}` });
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

describe("joining right after a league is created (KV still catching up)", () => {
  it("join finds the new league through its Durable Object, and both boards show both members", async () => {
    const kv = new LaggyKV();
    const env = makeEnv({}, kv);
    env.LEAGUE_ROOMS = fakeNamespace((state) => new LeagueRoom(state, env)) as any;
    const owner = await account(env, "owner28@example.com", true);
    const friend = await account(env, "friend28@example.com");
    const created = await call(env, "/leagues/create", { token: owner.token, body: { name: "Desk", summary: SUMMARY } });
    expect(created.status).toBe(201);
    const code = created.body.league.code as string;
    // KV doesn't show it yet.
    expect(await readLeague(kv as unknown as KVNamespace, code)).toBeNull();

    const joined = await call(env, "/leagues/join", { token: friend.token, body: { code, summary: { ...SUMMARY, displayName: "Friend" } } });
    expect(joined.status).toBe(200);
    expect(joined.body.league.members).toHaveLength(2);

    for (const who of [owner, friend]) {
      const board = await call(env, `/leagues?codes=${code}`, { token: who.token });
      expect(board.body.missing).toEqual([]);
      expect(board.body.leagues[0].members).toHaveLength(2);
    }
    kv.settle();
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members).sort()).toEqual([owner.uid, friend.uid].sort());
  });

  it("a code that doesn't exist is still 'No league found', and non-members still can't read a board", async () => {
    const kv = new LaggyKV();
    const env = makeEnv({}, kv);
    env.LEAGUE_ROOMS = fakeNamespace((state) => new LeagueRoom(state, env)) as any;
    const owner = await account(env, "owner28b@example.com", true);
    const other = await account(env, "other28@example.com");
    const j = await call(env, "/leagues/join", { token: other.token, body: { code: "ZZ9ZZ9", summary: SUMMARY } });
    expect(j.status).toBe(404);
    expect(j.body.error).toBe("No league found with that code.");
    const created = await call(env, "/leagues/create", { token: owner.token, body: { name: "Private", summary: SUMMARY } });
    const code = created.body.league.code as string;
    expect((await call(env, `/leagues?codes=${code}`, { token: other.token })).body).toEqual({ leagues: [], missing: [code] });
  });

  it("without a Durable Object bound (tests, local dev) the KV path is unchanged", async () => {
    const kv = new FakeKV();
    const env = makeEnv({}, kv);
    const owner = await account(env, "owner28c@example.com", true);
    const friend = await account(env, "friend28c@example.com");
    const code = (await call(env, "/leagues/create", { token: owner.token, body: { name: "Plain", summary: SUMMARY } })).body.league.code as string;
    expect((await call(env, "/leagues/join", { token: friend.token, body: { code, summary: SUMMARY } })).status).toBe(200);
  });
});
