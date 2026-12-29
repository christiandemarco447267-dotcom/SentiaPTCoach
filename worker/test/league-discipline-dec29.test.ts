/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 29, 2026: each member's Discipline Score next to return on the leaderboard. Members' apps send
// their current score with the existing standing updates; the server validates a 0–100 integer and
// keeps the latest one with its timestamp (no new Durable Object class or migration).
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { PUBLISH_MIN_INTERVAL_MS, resetLeagueLimiters, validateSummary } from "../src/leagues";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("Tue 2026-12-29 6:00 PM EST (UTC-05:00)");
const SUMMARY = { displayName: "Ana", disciplineScore: 72, monthlyReturnPct: 1.5 };

async function call(env: Env, path: string, init: { body?: unknown; token?: string } = {}, now = NOW) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: PAGES, "CF-Connecting-IP": "198.51.100.30" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const r = new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const res = await handle(r, env, ctx, fetch, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}

let env: Env;
beforeEach(() => {
  resetAccountLimiters();
  resetLeagueLimiters();
  env = makeEnv({}, new FakeKV());
});

describe("league Discipline Score", () => {
  it("validates a 0–100 integer score", () => {
    expect(validateSummary({ ...SUMMARY, disciplineScore: 0 })?.disciplineScore).toBe(0);
    expect(validateSummary({ ...SUMMARY, disciplineScore: 100 })?.disciplineScore).toBe(100);
    for (const bad of [-1, 101, 72.4, "72", null, Number.NaN, Number.POSITIVE_INFINITY]) expect(validateSummary({ ...SUMMARY, disciplineScore: bad })).toBeNull();
    const { disciplineScore: _drop, ...noScore } = SUMMARY;
    void _drop;
    expect(validateSummary(noScore)).toBeNull();
  });

  it("stores each member's latest score with its timestamp and shows it on the board", async () => {
    const res = await signUpAndVerify(env, { email: "ana@example.com", password: "correct horse battery", remember: true }, { now: NOW, ip: "198.51.100.31" });
    const token = res.body.token as string;
    const uid = res.body.account.id as string;
    const kv = env.SENTIA_KV as KVNamespace;
    const { getUser, putUser } = await import("../src/auth");
    const user = (await getUser(kv, uid))!;
    user.billing = { plan: "elite", status: "active", updatedAt: NOW, currentPeriodEnd: NOW + 30 * 86_400_000 };
    await putUser(kv, user);

    const code = (await call(env, "/leagues/create", { token, body: { name: "Process", summary: SUMMARY } })).body.league.code as string;
    const later = NOW + PUBLISH_MIN_INTERVAL_MS + 1;
    const pub = await call(env, "/leagues/publish", { token, body: { codes: [code], summary: { ...SUMMARY, disciplineScore: 64 } } }, later);
    expect(pub.body.updated).toEqual([code]);
    const board = await call(env, `/leagues?codes=${code}`, { token }, later + 1000);
    expect(board.body.leagues[0].members[0]).toMatchObject({ disciplineScore: 64, monthlyReturnPct: 1.5, updatedAt: later });
    // Bad scores are refused and change nothing.
    for (const bad of [101, 63.5, "64"]) {
      expect((await call(env, "/leagues/publish", { token, body: { codes: [code], summary: { ...SUMMARY, disciplineScore: bad } } }, later + 2 * PUBLISH_MIN_INTERVAL_MS)).status).toBe(400);
    }
    const after = await call(env, `/leagues?codes=${code}`, { token }, later + 3 * PUBLISH_MIN_INTERVAL_MS);
    expect(after.body.leagues[0].members[0]).toMatchObject({ disciplineScore: 64, updatedAt: later });
  });
});
