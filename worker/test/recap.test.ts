/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { getUser, putUser } from "../src/auth";
import {
  buildRecap,
  disciplineTrend,
  isRecapCron,
  RECAP_CRON,
  RECAP_PER_DAY,
  RECAP_PER_RUN,
  recapEmail,
  recapTip,
  recapWeekId,
  resetRecapLimiters,
  runRecapBatch,
  unsubscribeToken,
  weekReturns,
} from "../src/recap";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

// Saturday Dec 26, 2026, 13:00 UTC = 8:00 AM ET: the first weekly run.
const NOW = Date.parse("2026-12-26T13:00:00Z");
const DAY = 86_400_000;
const ADMIN = "admin-token-for-tests-0123456789";
const iso = (t: number) => new Date(t).toISOString();

function req(path: string, init: { body?: unknown; token?: string; method?: string; admin?: boolean; origin?: string | null } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.30" };
  if (init.origin !== null) headers.Origin = init.origin ?? PAGES;
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.admin) headers.Authorization = `Bearer ${ADMIN}`;
  return new Request(`https://api.test${path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

/** Fake Resend: records batch sends. */
function resend() {
  const batches: { body: any[]; idem: string | null; auth: string | null }[] = [];
  const state = { fail: false };
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.resend.com/emails/batch") {
      const h = new Headers(init?.headers);
      if (state.fail) return new Response("{}", { status: 500 });
      const body = JSON.parse(String(init?.body));
      batches.push({ body, idem: h.get("Idempotency-Key"), auth: h.get("Authorization") });
      return new Response(JSON.stringify({ data: body.map((_: unknown, i: number) => ({ id: `e${i}` })) }), { status: 200 });
    }
    return new Response("not mocked", { status: 599 });
  }) as typeof fetch;
  return { f, batches, state, all: () => batches.flatMap((b) => b.body) };
}

let kv: FakeKV;
let env: Env;
beforeEach(() => {
  resetAccountLimiters();
  resetRecapLimiters();
  kv = new FakeKV();
  env = makeEnv({ ADMIN_TOKEN: ADMIN, RESEND_API_KEY: RESEND_KEY, EMAIL_FROM: "Sentia <no-reply@sentiacoach.com>" }, kv);
});

async function call(path: string, init: Parameters<typeof req>[1] = {}, f: typeof fetch = fetch, now = NOW) {
  const res = await handle(req(path, init), env, ctx, f, now);
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* html */
  }
  return { status: res.status, body, headers: res.headers };
}

function sampleState(now: number) {
  const t = (d: number) => iso(now - d * DAY);
  return {
    version: 6,
    profileName: "Christian",
    cash: 5000,
    holdings: [{ symbol: "AAPL", shares: 10, avgCost: 200 }],
    transactions: [
      { type: "buy", symbol: "NVDA", amount: 500, cashAfter: 9500, note: "", mood: "excited", createdAt: t(20) },
      { type: "sell", symbol: "NVDA", amount: 450, realizedGain: -50, cashAfter: 9950, note: "", createdAt: t(18) },
      { type: "buy", symbol: "TSLA", amount: 300, cashAfter: 9650, note: "", mood: "excited", createdAt: t(15) },
      { type: "sell", symbol: "TSLA", amount: 280, realizedGain: -20, cashAfter: 9930, note: "", createdAt: t(12) },
      { type: "buy", symbol: "AAPL", amount: 2000, cashAfter: 7930, note: "", plan: { why: "w", exit: "e", risk: 100 }, createdAt: t(3) },
      { type: "buy", symbol: "MSFT", amount: 100, cashAfter: 7830, note: "", createdAt: t(2) },
      { type: "buy", symbol: "SPY", amount: 100, cashAfter: 7730, note: "Opening position", createdAt: t(1) },
    ],
    snapshots: [
      { t: t(9), value: 9900, spy: 600, flow: 0, src: "live" },
      { t: t(7.5), value: 10000, spy: 600, flow: 0, src: "live" },
      { t: t(3), value: 10100, spy: 603, flow: 0, src: "live" },
      { t: t(0.2), value: 10200, spy: 606, flow: 0, src: "live" },
    ],
    updatedAt: t(0.2),
    createdAt: t(40),
  };
}
const extras = () => ({ discipline: { days: [{ d: "2026-12-17", s: 64 }, { d: "2026-12-19", s: 66 }, { d: "2026-12-25", s: 71 }] } });

async function account(email: string) {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery", remember: true }, { now: NOW - DAY, ip: `198.51.100.${email.length}` });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, uid: res.body.account.id as string };
}
async function saveState(uid: string, state: unknown, ex: unknown = extras()) {
  await kv.put(`acct:state:${uid}`, JSON.stringify({ revision: 1, updatedAt: iso(NOW), savedAt: iso(NOW), payload: { schemaVersion: 6, updatedAt: iso(NOW), state, extras: ex } }));
}

describe("recap numbers", () => {
  it("counts the week's decision trades, value, week % vs SPY and Discipline change", () => {
    const r = buildRecap(sampleState(NOW), extras(), { name: "", email: "c@x.com" }, NOW);
    expect(r.trades).toBe(2); // the opening position doesn't count
    expect(r.buys).toBe(2);
    expect(r.portfolioValue).toBe(10200);
    expect(r.weekReturnPct).toBe(2); // 10000 → 10200 from the snapshot at/before the week start
    expect(r.spyReturnPct).toBe(1);
    expect(r.discipline).toBe(71);
    expect(r.disciplineChange).toBe(5); // vs Dec 19 (last score on/before a week ago, ET)
    expect(r.name).toBe("Christian");
    expect(r.tip).toContain("Excited");
  });

  it("falls back gracefully with no snapshots or scores", () => {
    const r = buildRecap({ cash: 1000, holdings: [{ shares: 2, avgCost: 50 }], transactions: [], snapshots: [], updatedAt: iso(NOW) }, undefined, { name: "Ana", email: "a@x.com" }, NOW);
    expect(r.portfolioValue).toBe(1100);
    expect(r.valueAtCost).toBe(true);
    expect(r.weekReturnPct).toBeNull();
    expect(r.discipline).toBeNull();
    expect(r.tip).toMatch(/No trades this week/);
    const mail = recapEmail("a@x.com", r, "https://api.sentiacoach.com/recap/unsubscribe?u=x&t=y");
    expect(mail.text).toContain("not investment".replace("not ", "nothing in this email is "));
    expect(mail.html).toContain("Unsubscribe in one click");
    expect(mail.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });

  it("tips: unplanned buys, then unreviewed sells, then their own lesson", () => {
    const buy = { type: "buy", symbol: "A", createdAt: iso(NOW - DAY) };
    expect(recapTip([buy], [buy], NOW)).toMatch(/1 of 1 buy this week had no written plan/);
    const sell = { type: "sell", symbol: "A", realizedGain: 5, createdAt: iso(NOW - DAY) };
    expect(recapTip([sell], [sell], NOW)).toMatch(/no review yet/);
    const reviewed = { ...sell, review: { rating: 4, lesson: "Waited for my <exit> price", reviewedAt: iso(NOW - DAY) } };
    expect(recapTip([reviewed], [reviewed], NOW)).toContain("Waited for my <exit> price");
    const html = recapEmail("a@x.com", buildRecap({ transactions: [reviewed], updatedAt: iso(NOW) }, undefined, { name: "A", email: "a" }, NOW), "u").html;
    expect(html).not.toContain("<exit>"); // escaped
  });

  it("weekReturns removes deposits; disciplineTrend ignores junk", () => {
    const snaps = [
      { t: iso(NOW - 8 * DAY), value: 1000, spy: 100, src: "live" },
      { t: iso(NOW - DAY), value: 2100, spy: 110, flow: 1000, src: "live" },
    ];
    expect(weekReturns(snaps, NOW - 7 * DAY, NOW)).toEqual({ returnPct: 10, spyReturnPct: 10 });
    expect(disciplineTrend([{ d: "x", s: 5 }, { d: "2026-12-25", s: 300 }], NOW)).toEqual({ score: null, change: null });
  });

  it("weeks are keyed by their Saturday; the cron runs Sat + Sun mornings ET", () => {
    expect(recapWeekId(NOW)).toBe("2026-12-26");
    expect(recapWeekId(NOW + DAY)).toBe("2026-12-26");
    expect(RECAP_CRON).toBe("*/2 13-16 * * SAT,SUN");
    expect(isRecapCron("*/2 13-16 * * sat,sun")).toBe(true);
    expect(isRecapCron("0 13-16 * * SAT,SUN")).toBe(false);
    expect(isRecapCron("17 7 * * *")).toBe(false);
  });
});

describe("opt-in and unsubscribe", () => {
  it("is off by default, opt-in needs a verified email, and toggling writes only on change", async () => {
    const a = await account("ana@example.com");
    expect((await call("/account/recap", { token: a.token })).body).toMatchObject({ enabled: false, eligible: true, email: "ana@example.com" });
    expect((await call("/account/recap")).status).toBe(401);
    expect((await call("/account/recap", { token: a.token, body: { enabled: "yes" } })).status).toBe(400);
    const on = await call("/account/recap", { token: a.token, body: { enabled: true } });
    expect(on.body.enabled).toBe(true);
    const writes = kv.writes;
    await call("/account/recap", { token: a.token, body: { enabled: true } });
    expect(kv.writes).toBe(writes);
    expect((await call("/account/recap", { token: a.token, body: { enabled: false } })).body.enabled).toBe(false);
    expect(kv.store.has(`recap:u:${a.uid}`)).toBe(false);

    const user = (await getUser(kv as unknown as KVNamespace, a.uid))!;
    user.emailVerified = false;
    await putUser(kv as unknown as KVNamespace, user);
    // An unverified account has no session at all, so it can't even reach the toggle.
    expect((await call("/account/recap", { token: a.token, body: { enabled: true } })).status).toBeGreaterThanOrEqual(401);
  });

  it("refuses opt-in when email isn't configured", async () => {
    const a = await account("bo@example.com");
    env.RESEND_API_KEY = "";
    const res = await call("/account/recap", { token: a.token, body: { enabled: true } });
    expect(res.status).toBe(403);
    expect(res.body.enabled).toBe(false);
  });

  it("one-click unsubscribe works with a signed link (GET and RFC 8058 POST), and only with it", async () => {
    const a = await account("cy@example.com");
    await call("/account/recap", { token: a.token, body: { enabled: true } });
    const t = (await unsubscribeToken(env, a.uid))!;
    expect((await call(`/recap/unsubscribe?u=${a.uid}&t=${t.slice(0, -1)}${t.endsWith("x") ? "y" : "x"}`, { origin: null })).status).toBe(400);
    expect(kv.store.has(`recap:u:${a.uid}`)).toBe(true);
    const ok = await call(`/recap/unsubscribe?u=${a.uid}&t=${t}`, { origin: null });
    expect(ok.status).toBe(200);
    expect(String(ok.body)).toContain("unsubscribed");
    expect(kv.store.has(`recap:u:${a.uid}`)).toBe(false);
    await call("/account/recap", { token: a.token, body: { enabled: true } });
    expect((await call(`/recap/unsubscribe?u=${a.uid}&t=${t}`, { origin: null, method: "POST" })).status).toBe(204);
    expect(kv.store.has(`recap:u:${a.uid}`)).toBe(false);
  });

  it("deleting the account drops the subscription", async () => {
    const a = await account("dee@example.com");
    await call("/account/recap", { token: a.token, body: { enabled: true } });
    expect((await call("/auth/delete", { token: a.token, body: { password: "correct horse battery" } })).status).toBe(200);
    expect(kv.store.has(`recap:u:${a.uid}`)).toBe(false);
  });
});

describe("weekly batch", () => {
  it("sends one Resend batch to opted-in, verified, active accounts only, once per week, within the write budget", async () => {
    const a = await account("ana@example.com");
    const b = await account("ben@example.com");
    const idle = await account("ida@example.com");
    const noOpt = await account("nate@example.com");
    for (const u of [a, b, idle]) await call("/account/recap", { token: u.token, body: { enabled: true } });
    await saveState(a.uid, sampleState(NOW));
    await saveState(b.uid, { ...sampleState(NOW), profileName: "" });
    await saveState(idle.uid, { cash: 1, holdings: [], transactions: [], snapshots: [], updatedAt: iso(NOW - 90 * DAY) });
    await saveState(noOpt.uid, sampleState(NOW));

    const mail = resend();
    const writes = kv.writes;
    const dry = await runRecapBatch(env, NOW, { dry: true, f: mail.f });
    expect(dry.wouldSend?.sort()).toEqual([a.uid, b.uid].sort());
    expect(dry.skipped).toEqual({ inactive: 1 });
    expect(mail.batches).toHaveLength(0);
    expect(kv.writes).toBe(writes);

    const run = await runRecapBatch(env, NOW, { f: mail.f });
    expect(run).toMatchObject({ sent: 2, failed: 0, skipped: { inactive: 1 }, left: 0 });
    expect(mail.batches).toHaveLength(1);
    const sent = mail.all();
    expect(sent.map((e: any) => e.to[0]).sort()).toEqual(["ana@example.com", "ben@example.com"]);
    expect(sent[0].from).toBe("Sentia <no-reply@sentiacoach.com>");
    expect(sent[0].headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.sentiacoach\.com\/recap\/unsubscribe\?u=u_/);
    expect(sent[0].headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent[0].text).toContain("is investment, financial or tax advice");
    expect(mail.batches[0]!.idem).toMatch(/^recap-2026-12-26-/);
    expect(kv.writes - writes).toBeLessThanOrEqual(2);

    // Later runs this weekend don't resend.
    const again = await runRecapBatch(env, NOW + 3600_000, { f: mail.f });
    expect(again.sent).toBe(0);
    expect(mail.batches).toHaveLength(1);
    const sunday = await runRecapBatch(env, NOW + DAY, { f: mail.f });
    expect(sunday.sent).toBe(0);
    // Next Saturday is a new week.
    await saveState(a.uid, sampleState(NOW + 7 * DAY));
    await saveState(b.uid, sampleState(NOW + 7 * DAY));
    expect((await runRecapBatch(env, NOW + 7 * DAY, { f: mail.f })).sent).toBe(2);
  });

  it("caps each run and each day; the rest wait (logged), and a failed send is retried next run", async () => {
    const uids: string[] = [];
    for (let i = 0; i < RECAP_PER_RUN + 5; i += 1) {
      const uid = `u_test${String(i).padStart(8, "0")}`;
      uids.push(uid);
      await kv.put(`acct:user:${uid}`, JSON.stringify({ id: uid, email: `p${i}@example.com`, name: "", createdAt: iso(NOW - 40 * DAY), passkeys: [] }));
      await kv.put(`recap:u:${uid}`, JSON.stringify({ at: NOW }));
      await saveState(uid, sampleState(NOW));
    }
    const mail = resend();
    mail.state.fail = true;
    const failed = await runRecapBatch(env, NOW, { f: mail.f });
    expect(failed).toMatchObject({ sent: 0, failed: RECAP_PER_RUN, left: 5 });
    mail.state.fail = false;
    const first = await runRecapBatch(env, NOW + 3600_000, { f: mail.f });
    expect(first.sent).toBe(RECAP_PER_RUN);
    expect(mail.all()).toHaveLength(RECAP_PER_RUN);
    const second = await runRecapBatch(env, NOW + 2 * 3600_000, { f: mail.f });
    expect(second.sent).toBe(5);

    // Daily cap: pretend today's quota is used up.
    const wk = JSON.parse(kv.store.get("recap:wk:2026-12-26")!);
    wk.done = [];
    wk.perDay["2026-12-26"] = RECAP_PER_DAY;
    await kv.put("recap:wk:2026-12-26", JSON.stringify(wk));
    const capped = await runRecapBatch(env, NOW + 3 * 3600_000, { f: mail.f });
    expect(capped.sent).toBe(0);
    expect(capped.skipped["cap-day"]).toBe(uids.length);
  });

  it("does nothing without Resend or subscribers", async () => {
    expect((await runRecapBatch(makeEnv({}, new FakeKV()), NOW)).sent).toBe(0);
    expect((await runRecapBatch(env, NOW)).sent).toBe(0);
  });
});

describe("admin", () => {
  it("preview is a dry run; the test send goes only to that account's own address", async () => {
    const a = await account("christian@example.com");
    await saveState(a.uid, sampleState(NOW));
    expect((await call("/admin/recap/preview?email=christian@example.com")).status).toBe(401);
    const preview = await call("/admin/recap/preview?email=christian@example.com", { admin: true, origin: null });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ dryRun: true, subscribed: false, recap: { trades: 2, discipline: 71 } });
    const html = await call("/admin/recap/preview?email=christian@example.com&format=html", { admin: true, origin: null });
    expect(String(html.body)).toContain("Coach tip for next week");

    const mail = resend();
    const sent = await call("/admin/recap/test", { admin: true, origin: null, body: { email: "christian@example.com" } }, mail.f);
    expect(sent.status).toBe(200);
    expect(sent.body.to).toBe("christian@example.com");
    const owner = await call("/admin/recap/test", { admin: true, origin: null, body: { email: "christian@example.com", to: "owner" } }, mail.f);
    expect(owner.body.to).toBe("christian@sentiacoach.com");
    // Any other "to" is ignored: it still goes to the account's own address.
    const other = await call("/admin/recap/test", { admin: true, origin: null, body: { email: "christian@example.com", to: "someone@else.com" } }, mail.f);
    expect(other.body.to).toBe("christian@example.com");
    expect(mail.all().map((e: any) => e.to[0])).toEqual(["christian@example.com", "christian@sentiacoach.com", "christian@example.com"]);
    expect(mail.all()[1].subject).toMatch(/^SENTIA TEST: Your Sentia week/);
    expect((await call("/admin/recap/test", { admin: true, origin: null, body: { email: "nobody@example.com" } }, mail.f)).status).toBe(404);
    expect((await call("/admin/recap/run", { admin: true, origin: null, body: { dry: false } })).status).toBe(400);
    expect((await call("/admin/recap/run", { admin: true, origin: null, body: { dry: true } })).body.dry).toBe(true);
    const status = await call("/admin/recap/status", { admin: true, origin: null });
    expect(status.body.limits).toMatchObject({ perRun: RECAP_PER_RUN, perDay: RECAP_PER_DAY });
  });
});
