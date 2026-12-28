/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { getUser, putUser } from "../src/auth";
import {
  generateCode,
  HEARTBEAT_MS,
  JOINS_PER_DAY,
  LEAGUE_CODE_RE,
  MAX_MEMBERS,
  normalizeCode,
  PUBLISH_MIN_INTERVAL_MS,
  readLeague,
  resetLeagueLimiters,
  validateLeagueName,
  validateSummary,
} from "../src/leagues";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("Sun 2026-12-20 3:00 PM EST (UTC-05:00)");
const SUMMARY = { displayName: "Christian", disciplineScore: 72, monthlyReturnPct: 3.456 };

function req(path: string, init: { body?: unknown; token?: string; method?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: PAGES, "CF-Connecting-IP": "198.51.100.20" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  return new Request(`https://api.test${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function call(env: Env, path: string, init: Parameters<typeof req>[1] = {}, now = NOW) {
  const res = await handle(req(path, init), env, ctx, fetch, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}

async function account(env: Env, email: string, plan: "elite" | "base" | "free" = "elite") {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery", remember: true }, { now: NOW, ip: `198.51.100.${email.length}` });
  expect(res.status).toBe(200);
  const uid = res.body.account.id as string;
  if (plan !== "free") {
    const kv = env.SENTIA_KV as KVNamespace;
    const user = (await getUser(kv, uid))!;
    user.billing = { plan, status: "active", updatedAt: NOW, currentPeriodEnd: NOW + 30 * 86_400_000 };
    await putUser(kv, user);
  }
  return { token: res.body.token as string, uid };
}

let kv: FakeKV;
let env: Env;
beforeEach(() => {
  resetAccountLimiters();
  resetLeagueLimiters();
  kv = new FakeKV();
  env = makeEnv({}, kv);
});

describe("league validation", () => {
  it("normalizes codes and generates readable ones", () => {
    expect(normalizeCode(" k7q-2mx ")).toBe("K7Q2MX");
    for (const bad of ["K7Q2M", "K7Q2MXX", "O0I1AA", 42, null]) expect(normalizeCode(bad)).toBeNull();
    for (let i = 0; i < 50; i += 1) expect(generateCode()).toMatch(LEAGUE_CODE_RE);
  });

  it("cleans names and rejects out-of-range summaries", () => {
    expect(validateLeagueName("  Weekend\u0000   Warriors ")).toBe("Weekend Warriors");
    expect(validateLeagueName("x".repeat(60))).toHaveLength(40);
    expect(validateLeagueName("   ")).toBeNull();
    expect(validateSummary(SUMMARY)).toEqual({ displayName: "Christian", disciplineScore: 72, monthlyReturnPct: 3.46 });
    expect(validateSummary({ ...SUMMARY, monthlyReturnPct: null })?.monthlyReturnPct).toBeNull();
    for (const bad of [
      { ...SUMMARY, displayName: "" },
      { ...SUMMARY, disciplineScore: 101 },
      { ...SUMMARY, disciplineScore: 7.5 },
      { ...SUMMARY, monthlyReturnPct: 5000 },
      { ...SUMMARY, monthlyReturnPct: "3" },
      null,
      [],
    ])
      expect(validateSummary(bad)).toBeNull();
    expect(validateSummary({ ...SUMMARY, displayName: "y".repeat(50) })?.displayName).toHaveLength(30);
  });
});

describe("/leagues routes", () => {
  it("requires a signed-in account", async () => {
    expect((await call(env, "/leagues?codes=K7Q2MX")).status).toBe(401);
    expect((await call(env, "/leagues/create", { body: { name: "x", summary: SUMMARY } })).status).toBe(401);
    expect((await call(env, "/leagues/create", { body: { name: "x", summary: SUMMARY }, token: "x".repeat(43) })).status).toBe(401);
    expect((await call(makeEnv({}, null), "/leagues/join", { body: {} })).status).toBe(503);
  });

  it("two accounts create + join a league and see each other ranked on the leaderboard", async () => {
    const a = await account(env, "ana@example.com");
    const b = await account(env, "ben@example.com");

    const created = await call(env, "/leagues/create", { token: a.token, body: { name: "Weekend Warriors", summary: SUMMARY } });
    expect(created.status).toBe(201);
    const code = created.body.league.code as string;
    expect(code).toMatch(LEAGUE_CODE_RE);
    expect(created.body.league).toMatchObject({ name: "Weekend Warriors", members: [{ you: true, displayName: "Christian", disciplineScore: 72, monthlyReturnPct: 3.46 }] });

    // B can't peek before joining: the code looks missing.
    expect((await call(env, `/leagues?codes=${code}`, { token: b.token })).body).toEqual({ leagues: [], missing: [code] });

    const joined = await call(env, "/leagues/join", { token: b.token, body: { code: code.toLowerCase().replace(/(...)/, "$1-"), summary: { displayName: "Ben", disciplineScore: 80, monthlyReturnPct: -1 } } });
    expect(joined.status).toBe(200);
    expect(joined.body.league.members).toHaveLength(2);

    for (const who of [a, b]) {
      const board = await call(env, `/leagues?codes=${code}`, { token: who.token });
      expect(board.status).toBe(200);
      const members = board.body.leagues[0].members as any[];
      expect(members.map((m) => m.displayName).sort()).toEqual(["Ben", "Christian"]);
      expect(members.filter((m) => m.you)).toHaveLength(1);
      // Account ids never leave the server.
      expect(JSON.stringify(board.body)).not.toContain(a.uid);
      expect(JSON.stringify(board.body)).not.toContain(b.uid);
    }
    // One KV key per league holds the whole leaderboard.
    expect([...kv.store.keys()].filter((k) => k.startsWith("lg:"))).toEqual([`lg:${code}`]);
  });

  it("joining needs a real code; creating needs Elite, joining is free; members can always leave", async () => {
    const a = await account(env, "ana@example.com");
    const free = await account(env, "fred@example.com", "free");
    expect((await call(env, "/leagues/join", { token: a.token, body: { code: "K7Q2MX", summary: SUMMARY } })).status).toBe(404);
    expect((await call(env, "/leagues/join", { token: a.token, body: { code: "nope", summary: SUMMARY } })).status).toBe(400);
    const notElite = await call(env, "/leagues/create", { token: free.token, body: { name: "Mine", summary: SUMMARY } });
    expect(notElite.status).toBe(403);
    expect(notElite.body.upgrade).toBe(true);
    const code = (await call(env, "/leagues/create", { token: a.token, body: { name: "Mine", summary: SUMMARY } })).body.league.code;
    // Dec 21, 2026: friends on Free (and Base) join by invite and see the leaderboard.
    const joined = await call(env, "/leagues/join", { token: free.token, body: { code, summary: { ...SUMMARY, displayName: "Fred" } } });
    expect(joined.status).toBe(200);
    expect(joined.body.league.members).toHaveLength(2);
    const base = await account(env, "bea@example.com", "base");
    expect((await call(env, "/leagues/join", { token: base.token, body: { code, summary: SUMMARY } })).status).toBe(200);
    const board = await call(env, `/leagues?codes=${code}`, { token: free.token });
    expect(board.status).toBe(200);
    expect(board.body.leagues[0].members.map((m: any) => m.displayName).sort()).toEqual(["Christian", "Christian", "Fred"]);
    expect(board.body.leagues[0].members.filter((m: any) => m.you)).toHaveLength(1);
    // Free members publish their own row like anyone else.
    const pub = await call(env, "/leagues/publish", { token: free.token, body: { codes: [code], summary: { ...SUMMARY, displayName: "Fred", disciplineScore: 80 } } }, NOW + PUBLISH_MIN_INTERVAL_MS + 1);
    expect(pub.body.updated).toEqual([code]);
    expect((await call(env, "/leagues/leave", { token: free.token, body: { code } })).status).toBe(200);

    const left = await call(env, "/leagues/leave", { token: a.token, body: { code } });
    expect(left.status).toBe(200);
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members)).toEqual([base.uid]);
  });

  it("after leaving, score posts are refused and the board reports the league missing (client then forgets it)", async () => {
    const a = await account(env, "ana@example.com");
    const b = await account(env, "ben@example.com", "free");
    const code = (await call(env, "/leagues/create", { token: a.token, body: { name: "Leavers", summary: SUMMARY } })).body.league.code;
    expect((await call(env, "/leagues/join", { token: b.token, body: { code, summary: { ...SUMMARY, displayName: "Ben" } } })).status).toBe(200);
    expect((await call(env, "/leagues/leave", { token: b.token, body: { code } })).status).toBe(200);
    // B's old app still has the code saved and keeps publishing: never re-adds a row.
    const later = NOW + HEARTBEAT_MS + PUBLISH_MIN_INTERVAL_MS + 1;
    const pub = await call(env, "/leagues/publish", { token: b.token, body: { codes: [code], summary: { ...SUMMARY, displayName: "Ben", disciplineScore: 99 } } }, later);
    expect(pub.body).toMatchObject({ missing: [code], updated: [] });
    const board = await call(env, `/leagues?codes=${code}`, { token: b.token }, later);
    expect(board.body).toMatchObject({ leagues: [], missing: [code] });
    expect(Object.keys((await readLeague(kv as unknown as KVNamespace, code))!.members)).toEqual([a.uid]);
  });

  it("publishes only real changes (free-plan KV write budget)", async () => {
    const a = await account(env, "ana@example.com");
    const code = (await call(env, "/leagues/create", { token: a.token, body: { name: "Budget", summary: SUMMARY } })).body.league.code;
    const writes = kv.writes;

    const same = await call(env, "/leagues/publish", { token: a.token, body: { codes: [code], summary: SUMMARY } }, NOW + 60_000);
    expect(same.body).toMatchObject({ unchanged: [code], updated: [] });
    expect(kv.writes).toBe(writes);

    const better = { ...SUMMARY, disciplineScore: 75 };
    const tooSoon = await call(env, "/leagues/publish", { token: a.token, body: { codes: [code], summary: better } }, NOW + 60_000);
    expect(tooSoon.body.throttled).toEqual([code]);
    expect(kv.writes).toBe(writes);

    const later = await call(env, "/leagues/publish", { token: a.token, body: { codes: [code, "ZZZZZZ"], summary: better } }, NOW + PUBLISH_MIN_INTERVAL_MS + 1);
    expect(later.body).toMatchObject({ updated: [code], missing: ["ZZZZZZ"] });
    expect(kv.writes).toBe(writes + 1);

    const heartbeat = await call(env, "/leagues/publish", { token: a.token, body: { codes: [code], summary: better } }, NOW + PUBLISH_MIN_INTERVAL_MS + HEARTBEAT_MS + 2);
    expect(heartbeat.body.updated).toEqual([code]);

    expect((await call(env, "/leagues/publish", { token: a.token, body: { codes: [], summary: better } })).status).toBe(400);
    expect((await call(env, "/leagues/publish", { token: a.token, body: { codes: [code], summary: { ...better, disciplineScore: 500 } } })).status).toBe(400);
  });

  it("caps new joins per account per day (free joins can't be abused)", async () => {
    const a = await account(env, "ana@example.com");
    const free = await account(env, "fay@example.com", "free");
    const codes: string[] = [];
    for (let i = 0; i < JOINS_PER_DAY + 1; i += 1) {
      const code = generateCode();
      await kv.put(`lg:${code}`, JSON.stringify({ v: 1, name: `L${i}`, createdBy: a.uid, createdAt: NOW, members: { [a.uid]: { ...SUMMARY, joinedAt: NOW, updatedAt: NOW } } }));
      codes.push(code);
    }
    for (let i = 0; i < JOINS_PER_DAY; i += 1) {
      resetLeagueLimiters();
      expect((await call(env, "/leagues/join", { token: free.token, body: { code: codes[i], summary: SUMMARY } })).status).toBe(200);
    }
    resetLeagueLimiters();
    expect((await call(env, "/leagues/join", { token: free.token, body: { code: codes[JOINS_PER_DAY], summary: SUMMARY } })).status).toBe(429);
    // Re-joining a league you're already in doesn't count against the cap.
    expect((await call(env, "/leagues/join", { token: free.token, body: { code: codes[0], summary: SUMMARY } })).status).toBe(200);
  });

  it("caps league size and daily creates", async () => {
    const a = await account(env, "ana@example.com");
    const code = (await call(env, "/leagues/create", { token: a.token, body: { name: "Full", summary: SUMMARY } })).body.league.code;
    const rec = (await readLeague(kv as unknown as KVNamespace, code))!;
    for (let i = 1; i < MAX_MEMBERS; i += 1) rec.members[`u${i}`] = { ...SUMMARY, joinedAt: NOW, updatedAt: NOW };
    await kv.put(`lg:${code}`, JSON.stringify(rec));
    const b = await account(env, "ben@example.com");
    expect((await call(env, "/leagues/join", { token: b.token, body: { code, summary: SUMMARY } })).status).toBe(409);

    for (let i = 1; i < 10; i += 1) {
      resetLeagueLimiters();
      expect((await call(env, "/leagues/create", { token: a.token, body: { name: `L${i}`, summary: SUMMARY } })).status).toBe(201);
    }
    expect((await call(env, "/leagues/create", { token: a.token, body: { name: "one too many", summary: SUMMARY } })).status).toBe(429);
  });

  it("deleting an account removes it from its leagues", async () => {
    const a = await account(env, "ana@example.com");
    const b = await account(env, "ben@example.com");
    const code = (await call(env, "/leagues/create", { token: a.token, body: { name: "Bye", summary: SUMMARY } })).body.league.code;
    await call(env, "/leagues/join", { token: b.token, body: { code, summary: { ...SUMMARY, displayName: "Ben" } } });
    const updatedAt = new Date(NOW).toISOString();
    const saved = await call(env, "/account/state", { token: b.token, body: { baseRevision: 0, payload: { state: { version: 5, updatedAt, leagues: [code] } } } });
    expect(saved.status).toBe(200);
    const del = await call(env, "/auth/delete", { token: b.token, body: { password: "correct horse battery" } });
    expect(del.status).toBe(200);
    const members = Object.values((await readLeague(kv as unknown as KVNamespace, code))!.members);
    expect(members.map((m) => m.displayName)).toEqual(["Christian"]);
  });
});
