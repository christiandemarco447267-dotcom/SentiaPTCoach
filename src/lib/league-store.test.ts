import assert from "node:assert/strict";
import { test } from "node:test";
import { createLeague, fetchLeagues, joinLeague, leaveLeague, parseBoard, publishKey, publishSummary } from "./league-store";
import { rankLeague } from "./leagues";
import { AccountError, SESSION_KEY, startSentiaSession } from "./sentia-accounts";

const SUMMARY = { displayName: "Christian", disciplineScore: 72, monthlyReturnPct: 3.46 };
const board = (code: string) => ({
  code,
  name: "Weekend Warriors",
  members: [
    { id: "a1", you: true, displayName: "Christian", disciplineScore: 72, monthlyReturnPct: 3.46, updatedAt: 1_766_260_800_000 },
    { id: "b2", you: false, displayName: "Ben", disciplineScore: 80, monthlyReturnPct: null, updatedAt: 1_766_260_800_000 },
  ],
});

test("parseBoard keeps valid members, marks me, and drops malformed rows", () => {
  const raw = board("K7Q2MX");
  raw.members.push({ id: "", you: false, displayName: "x", disciplineScore: 1, monthlyReturnPct: 0, updatedAt: 0 });
  raw.members.push({ id: "c3", you: false, displayName: "Cheat", disciplineScore: 900, monthlyReturnPct: 0, updatedAt: 0 });
  const parsed = parseBoard(raw);
  assert.ok(parsed);
  assert.equal(parsed.youId, "a1");
  assert.deepEqual(parsed.members.map((m) => m.uid), ["a1", "b2"]);
  assert.deepEqual(rankLeague(parsed.members).map((m) => m.displayName), ["Ben", "Christian"]);
  assert.equal(parseBoard({ ...raw, code: "nope" }), null);
  assert.equal(parseBoard(null), null);
});

test("publishKey only changes when what's shared changes", () => {
  assert.equal(publishKey(["B22222", "A22222"], SUMMARY), publishKey(["A22222", "B22222"], SUMMARY));
  assert.notEqual(publishKey(["A22222"], SUMMARY), publishKey(["A22222"], { ...SUMMARY, disciplineScore: 73 }));
  assert.notEqual(publishKey(["A22222"], SUMMARY), publishKey(["A22222"], { ...SUMMARY, monthlyReturnPct: null }));
});

test("signed out: league calls refuse before touching the network", async () => {
  await assert.rejects(createLeague("Mine", SUMMARY), (e: unknown) => e instanceof AccountError && e.status === 401);
});

test("signed in: calls the Sentia API with the account's bearer token", async () => {
  const token = "t".repeat(43);
  const store = new Map<string, string>([[SESSION_KEY, JSON.stringify({ token, expiresAt: Date.now() + 3_600_000, remember: true, account: { id: "u1", email: "c@example.com" } })]]);
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  const g = globalThis as unknown as Record<string, unknown>;
  const realFetch = globalThis.fetch;
  g.window = { localStorage: storage, sessionStorage: storage, addEventListener: () => undefined };
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), method: init.method ?? "GET", auth: headers.get("Authorization"), body: init.body ? JSON.parse(String(init.body)) : null });
    const path = new URL(String(url)).pathname;
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/auth/me") return reply({ account: { id: "u1", email: "c@example.com" } });
    if (path === "/leagues/create") return reply({ league: board("K7Q2MX") }, 201);
    if (path === "/leagues/join") return (init.body as string).includes("ZZZZZZ") ? reply({ error: "No league found with that code." }, 404) : reply({ league: board("H4ND2E") });
    if (path === "/leagues") return reply({ leagues: [board("K7Q2MX")], missing: ["H4ND2E"] });
    if (path === "/leagues/publish") return reply({ updated: ["K7Q2MX"], unchanged: [], throttled: ["H4ND2E"], missing: [] });
    if (path === "/leagues/leave") return reply({ ok: true });
    return reply({ error: "not found" }, 404);
  }) as typeof fetch;
  try {
    startSentiaSession();
    const created = await createLeague("  Weekend   Warriors ", SUMMARY);
    assert.equal(created.code, "K7Q2MX");
    const createCall = calls.find((c) => c.url.endsWith("/leagues/create"));
    assert.ok(createCall);
    assert.equal(createCall.auth, `Bearer ${token}`);
    assert.deepEqual(createCall.body, { name: "Weekend Warriors", summary: SUMMARY });

    assert.equal((await joinLeague("H4ND2E", SUMMARY)).code, "H4ND2E");
    await assert.rejects(joinLeague("ZZZZZZ", SUMMARY), (e: unknown) => e instanceof AccountError && e.status === 404 && /No league/.test(e.message));

    const boards = await fetchLeagues(["K7Q2MX", "H4ND2E"]);
    assert.deepEqual(boards.leagues.map((b) => b.code), ["K7Q2MX"]);
    assert.deepEqual(boards.missing, ["H4ND2E"]);
    assert.ok(calls.some((c) => c.method === "GET" && c.url.endsWith("/leagues?codes=K7Q2MX,H4ND2E")));

    assert.deepEqual(await publishSummary(["K7Q2MX", "H4ND2E"], SUMMARY), { updated: ["K7Q2MX"], unchanged: [], throttled: ["H4ND2E"], missing: [] });
    await leaveLeague("K7Q2MX");
    assert.deepEqual(calls.at(-1)?.body, { code: "K7Q2MX" });
    // Nothing but the summary (name, score, 30-day return) is ever sent.
    for (const c of calls.filter((x) => x.body && typeof x.body === "object" && "summary" in (x.body as object))) {
      assert.deepEqual(Object.keys((c.body as { summary: object }).summary).sort(), ["disciplineScore", "displayName", "monthlyReturnPct"]);
    }
  } finally {
    globalThis.fetch = realFetch;
    delete g.window;
  }
});

test("leagues no longer touch Firebase", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/lib/league-store.ts", "src/components/leagues-view.tsx", "src/app/app/leagues/page.tsx"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /from ["'][^"']*firebase/i, f);
  }
  // Signed-out visitors get the sign-in prompt (not the Elite upgrade page).
  const view = readFileSync("src/components/leagues-view.tsx", "utf8");
  assert.match(view, /configured && signedIn && account \? <Leagues/);
  assert.match(view, /\/signin\?next=/);
});

test("leagues the server says I left are forgotten locally, never re-joined (Dec 28 live finding)", async () => {
  const { codesToForget, forgotLeaguesNotice } = await import("./league-store");
  // Left 33BYNH on another device: the server lists it as missing → drop it here too.
  assert.deepEqual(codesToForget(["K7Q2MX", "33BYNH"], ["33BYNH"]), ["33BYNH"]);
  // Codes the server returns in another case still match; codes I never saved are ignored.
  assert.deepEqual(codesToForget(["33BYNH"], ["33bynh", "ZZZZZZ"]), ["33BYNH"]);
  assert.deepEqual(codesToForget(["K7Q2MX"], []), []);
  assert.equal(forgotLeaguesNotice([]), "");
  assert.match(forgotLeaguesNotice(["33BYNH"]), /^Removed league 33BYNH from this device: you're no longer a member/);
  assert.match(forgotLeaguesNotice(["A1B2C3", "33BYNH"]), /^Removed leagues A1B2C3, 33BYNH from this device/);
});

test("the leagues screen has no silent re-join path left", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../components/leagues-view.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /rejoinTried/);
  assert.match(src, /codesToForget\(saved, gone\)/);
  assert.match(src, /forgetGone\(codesKey\.split\(","\), res\.missing\)/);
  assert.match(src, /actions\.forgetLeague\(c\)/);
  // joinLeague is only called from the user's own Join action.
  assert.equal(src.match(/joinLeague\(/g)?.length, 1);
});
