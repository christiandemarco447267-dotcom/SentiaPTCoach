// F23 (Dec 23, 2026): free coaching's shared ceilings. A room of signed-in free members on one network
// no longer runs out together, and guests can't use up the whole-site free allowance.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { ctx, makeEnv, mockFetch, PAGES, signUpAndVerify, sseStream } from "./helpers";

const NOW = Date.UTC(2026, 11, 23, 17, 0, 0);
const okStream = () => mockFetch([["api.openai.com", () => new Response(sseStream(['data: {"choices":[{"delta":{"content":"ok"}}]}']))]]);
const ask = (token: string | undefined, ip: string) =>
  new Request("https://api.test/coach", {
    method: "POST",
    headers: { Origin: PAGES, "CF-Connecting-IP": ip, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ question: "How am I doing?", context: "" }),
  });

beforeEach(() => resetAccountLimiters());

describe("F23: free AI coach ceilings", () => {
  it("8 signed-in free members on one network each get their own 5 (the per-network cap is for guests)", async () => {
    const env = makeEnv({ OPENAI_API_KEY: "k", COACH_DAILY_LIMIT_PER_IP: "10" });
    const { f } = okStream();
    const tokens: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const r = await signUpAndVerify(env, { email: `student${i}@example.com`, password: "correct horse battery" }, { now: NOW, ip: `198.51.100.${60 + i}` });
      tokens.push(r.body.token as string);
    }
    const statuses: number[] = [];
    let t = 0;
    for (const token of tokens) for (let q = 0; q < 5; q += 1) statuses.push((await handle(ask(token, "203.0.113.77"), env, ctx, f, NOW + (t += 11_000))).status);
    // Before the fix the 11th question on this network was refused (30 by default) for everyone.
    expect(statuses.filter((s) => s === 200)).toHaveLength(40);
    // Guests on the same network still share one small allowance.
    const guest: number[] = [];
    for (let i = 0; i < 11; i += 1) guest.push((await handle(ask(undefined, "203.0.113.78"), env, ctx, f, NOW + (t += 11_000))).status);
    expect(guest.filter((s) => s === 200)).toHaveLength(5);
  });

  it("guests can use at most half of the whole-site free cap; signed-in members keep the rest", async () => {
    const env = makeEnv({ OPENAI_API_KEY: "k", COACH_DAILY_LIMIT_TOTAL: "10" });
    const { f } = okStream();
    let t = 0;
    const guests: number[] = [];
    for (let i = 0; i < 8; i += 1) guests.push((await handle(ask(undefined, `192.0.2.${i + 1}`), env, ctx, f, NOW + (t += 11_000))).status);
    expect(guests.filter((s) => s === 200)).toHaveLength(5);
    const r = await signUpAndVerify(env, { email: "member@example.com", password: "correct horse battery" }, { now: NOW, ip: "198.51.100.90" });
    const member: number[] = [];
    for (let i = 0; i < 5; i += 1) member.push((await handle(ask(r.body.token as string, "192.0.2.200"), env, ctx, f, NOW + (t += 11_000))).status);
    expect(member).toEqual([200, 200, 200, 200, 200]);
  });

  it("the whole-site cap is 2,000 a day (guests half); /coach/usage reports it", async () => {
    const usage = async (env: ReturnType<typeof makeEnv>) =>
      (await (await handle(new Request("https://api.test/coach/usage", { headers: { Origin: PAGES, "CF-Connecting-IP": "203.0.113.90" } }), env, ctx, fetch, NOW)).json()) as Record<string, unknown>;
    // wrangler.toml sets COACH_DAILY_LIMIT_TOTAL = "2000" (Dec 23, 2026); the code default matches.
    const toml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.toml"), "utf8");
    expect(toml).toMatch(/^COACH_DAILY_LIMIT_TOTAL = "2000"$/m);
    expect(await usage(makeEnv({ COACH_DAILY_LIMIT_TOTAL: "2000" }))).toMatchObject({ plan: "free", limit: 5, siteLimit: 2000, guestSiteLimit: 1000 });
    expect(await usage(makeEnv({}))).toMatchObject({ siteLimit: 2000, guestSiteLimit: 1000 });
    expect(await usage(makeEnv({ COACH_DAILY_LIMIT_TOTAL: "10" }))).toMatchObject({ siteLimit: 10, guestSiteLimit: 5 });
  });
});
