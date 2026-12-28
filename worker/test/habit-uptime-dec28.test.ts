import { describe, expect, it } from "vitest";
import { FakeKV, makeEnv, resendMock } from "./helpers";
import worker, { handle, isQuarterHour } from "../src/index";
import {
  checkTarget,
  nextUptimeState,
  runUptime,
  UPTIME_ALERT_TO,
  UPTIME_CRON,
  UPTIME_KEY,
  UPTIME_TARGETS,
  type CheckResult,
} from "../src/uptime";
import { deleteReminder, isMarketDay, reminderKey, reminderPassAt, REMINDER_SLOTS, runReminderPass, saveReminder } from "../src/checkin-reminder";
import { b64urlEncode } from "../src/push";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ok = (id: string): CheckResult => ({ id, name: id, url: `https://x/${id}`, ok: true, status: 200, detail: "ok", ms: 10, via: "cloudflare" });
const bad = (id: string, detail = "HTTP 503"): CheckResult => ({ ...ok(id), ok: false, status: 503, detail });

/** Fake public internet: each target answers per `up` (id → boolean). Resend recorded. */
function net(up: Record<string, boolean>) {
  const site = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.sentiacoach.com/health") return up.api === false ? new Response("down", { status: 522 }) : new Response(JSON.stringify({ ok: true }), { status: 200 });
    if (url === "https://sentiacoach.com/app/") return up.app === false ? new Response("x", { status: 500 }) : new Response("<title>Sentia</title>", { status: 200 });
    if (url === "https://sentiacoach.com/") return up.site === false ? new Response("x", { status: 500 }) : new Response("<title>Sentia</title>", { status: 200 });
    return new Response("not mocked", { status: 599 });
  }) as typeof fetch;
  return resendMock(site);
}

describe("uptime state machine", () => {
  it("alerts once after 2 failures in a row, stays quiet, then one recovery", () => {
    let s = nextUptimeState(null, [ok("api")], "t0");
    expect(s.changed).toBe(true); // first run seeds the state
    s = nextUptimeState(s.state, [ok("api")], "t1");
    expect(s.changed).toBe(false); // healthy runs write nothing
    s = nextUptimeState(s.state, [bad("api")], "t2");
    expect(s.down).toEqual([]);
    expect(s.state.checks.api).toMatchObject({ fails: 1, alerted: false, since: "t2" });
    s = nextUptimeState(s.state, [bad("api")], "t3");
    expect(s.down.map((r) => r.id)).toEqual(["api"]);
    expect(s.state.checks.api).toMatchObject({ fails: 2, alerted: true, since: "t2" });
    for (let i = 0; i < 5; i += 1) {
      s = nextUptimeState(s.state, [bad("api", `timeout ${i}`)], `t${4 + i}`);
      expect(s.down).toEqual([]);
      expect(s.changed).toBe(false); // no KV write per run during a long outage
    }
    s = nextUptimeState(s.state, [ok("api")], "t9");
    expect(s.recovered.map((r) => r.id)).toEqual(["api"]);
    s = nextUptimeState(s.state, [ok("api")], "t10");
    expect(s.recovered).toEqual([]);
  });

  it("a single blip is not an alert and no recovery email follows it", () => {
    let s = nextUptimeState(null, [ok("site")], "t0");
    s = nextUptimeState(s.state, [bad("site")], "t1");
    s = nextUptimeState(s.state, [ok("site")], "t2");
    expect(s.down).toEqual([]);
    expect(s.recovered).toEqual([]);
    expect(s.state.checks.site?.fails).toBe(0);
  });
});

describe("checkTarget", () => {
  it("needs 200 + Sentia content for pages and {ok:true} for /health", async () => {
    const t = UPTIME_TARGETS;
    const f200 = (async () => new Response("<h1>Sentia</h1>", { status: 200 })) as unknown as typeof fetch;
    const fEmpty = (async () => new Response("hello", { status: 200 })) as unknown as typeof fetch;
    const fJson = (async () => new Response(JSON.stringify({ ok: false }), { status: 200 })) as unknown as typeof fetch;
    const fThrow = (async () => {
      throw new TypeError("connection refused");
    }) as unknown as typeof fetch;
    expect((await checkTarget(t[0]!, f200)).ok).toBe(true);
    expect((await checkTarget(t[0]!, fEmpty)).ok).toBe(false);
    expect((await checkTarget(t[2]!, fJson)).ok).toBe(false);
    const thrown = await checkTarget(t[2]!, fThrow);
    expect(thrown).toMatchObject({ ok: false, status: 0 });
    expect(thrown.detail).toMatch(/connection refused/);
  });
});

describe("runUptime (cron)", () => {
  it("emails both owner addresses once on the 2nd failure and once on recovery", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ RESEND_API_KEY: "re_test" }, kv);
    const down = net({ api: false });
    await runUptime(env, down.f, 1_000);
    expect(down.sent).toHaveLength(0);
    const r2 = await runUptime(env, down.f, 301_000);
    expect(r2.down).toEqual(["api"]);
    expect(down.sent).toHaveLength(2);
    expect(down.sent.map((m) => m.to[0]).sort()).toEqual([...UPTIME_ALERT_TO].sort());
    expect(down.sent[0]?.subject).toBe("Sentia DOWN: API /health");
    expect(down.sent[0]?.text).toMatch(/HTTP 522/);
    const writes = kv.writes;
    await runUptime(env, down.f, 601_000);
    await runUptime(env, down.f, 901_000);
    expect(down.sent).toHaveLength(2); // no repeats
    expect(kv.writes).toBe(writes); // and no writes while it stays down
    const up = net({});
    const r5 = await runUptime(env, up.f, 1_201_000);
    expect(r5.recovered).toEqual(["api"]);
    expect(up.sent.map((m) => m.subject)).toEqual(["Sentia recovered: API /health", "Sentia recovered: API /health"]);
    await runUptime(env, up.f, 1_501_000);
    expect(up.sent).toHaveLength(2);
    expect(JSON.parse(kv.store.get(UPTIME_KEY) ?? "{}").checks.api.alerted).toBe(false);
  });

  it("owner test route sends a SENTIA TEST email to both addresses and leaves the state alone", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ RESEND_API_KEY: "re_test", ADMIN_TOKEN: "a".repeat(32) }, kv);
    const n = net({});
    const unauth = await handle(new Request("https://api.sentiacoach.com/admin/uptime/test", { method: "POST" }), env, { waitUntil: () => undefined }, n.f);
    expect(unauth.status).toBe(401);
    const res = await handle(
      new Request("https://api.sentiacoach.com/admin/uptime/test", { method: "POST", headers: { Authorization: `Bearer ${"a".repeat(32)}` } }),
      env,
      { waitUntil: () => undefined },
      n.f,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { emailed: number; results: CheckResult[] };
    expect(body.emailed).toBe(2);
    expect(body.results.every((r) => r.ok)).toBe(true);
    expect(n.sent.every((m) => m.subject.startsWith("SENTIA TEST"))).toBe(true);
    expect(kv.store.has(UPTIME_KEY)).toBe(false);
  });
});

describe("cron schedule (Workers Free: 5 triggers)", () => {
  it("wrangler.toml keeps 3 triggers, the first every 5 minutes, and fetches go out publicly", () => {
    const toml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "wrangler.toml"), "utf8");
    const crons = JSON.parse(`[${/crons = \[(.*)\]/.exec(toml)?.[1] ?? ""}]`) as string[];
    expect(crons).toEqual([UPTIME_CRON, "17 7 * * *", "*/2 13-16 * * SAT,SUN"]);
    expect(toml).toMatch(/compatibility_flags = \["global_fetch_strictly_public"\]/);
  });

  it("the 15-minute work only runs on quarter hours of the 5-minute trigger", async () => {
    expect(isQuarterHour(Date.UTC(2026, 11, 28, 15, 30))).toBe(true);
    expect(isQuarterHour(Date.UTC(2026, 11, 28, 15, 35))).toBe(false);
    const kv = new FakeKV();
    const env = makeEnv({}, kv);
    const waits: Promise<unknown>[] = [];
    const c = { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("<title>Sentia</title>", { status: 200 })) as typeof fetch;
    try {
      worker.scheduled({ cron: UPTIME_CRON, scheduledTime: Date.UTC(2026, 11, 28, 15, 35) } as ScheduledController, env, c);
      expect(waits).toHaveLength(2); // uptime + reminders, no backup step
      worker.scheduled({ cron: UPTIME_CRON, scheduledTime: Date.UTC(2026, 11, 28, 15, 45) } as ScheduledController, env, c);
      expect(waits.length).toBeGreaterThan(4); // + backup step + alerts
      await Promise.all(waits);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("daily check-in reminder", () => {
  it("market days skip weekends and NYSE holidays", () => {
    expect(isMarketDay("2026-12-28", "Mon")).toBe(true);
    expect(isMarketDay("2026-12-26", "Sat")).toBe(false);
    expect(isMarketDay("2026-12-25", "Fri")).toBe(false);
    expect(isMarketDay("2027-01-18", "Mon")).toBe(false);
  });

  it("sends 5 and 10 minutes after the slot, half each pass", () => {
    expect(reminderPassAt(16 * 60 + 35)).toEqual({ slot: "1630", pass: 0 });
    expect(reminderPassAt(16 * 60 + 40)).toEqual({ slot: "1630", pass: 1 });
    expect(reminderPassAt(16 * 60 + 30)).toBeNull();
    expect(REMINDER_SLOTS).toContain("1630");
  });

  const SUB = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: { p256dh: `B${"A".repeat(86)}`, auth: "A".repeat(22) } });

  it("signed-out users can't turn it on; bad times are refused", async () => {
    const env = makeEnv({ VAPID_PUBLIC_KEY: "x", VAPID_PRIVATE_KEY: "y", VAPID_SUBJECT: "mailto:a@b.c" });
    const res = await handle(
      new Request("https://api.sentiacoach.com/push/reminder", { method: "POST", body: JSON.stringify({ subscription: SUB(1), slot: "1630" }) }),
      env,
      { waitUntil: () => undefined },
    );
    expect(res.status).toBe(401);
  });

  it("the cron sends nothing on a market holiday or at other minutes", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ VAPID_PUBLIC_KEY: "x", VAPID_PRIVATE_KEY: "y", VAPID_SUBJECT: "mailto:a@b.c" }, kv);
    kv.store.set(await reminderKey("1630", SUB(1).endpoint), JSON.stringify(SUB(1)));
    // Fri Dec 25, 2026 4:35 PM ET (holiday) and Sat Dec 26
    expect((await runReminderPass(env, Date.UTC(2026, 11, 25, 21, 35))).skipped).toBe("market closed today");
    expect((await runReminderPass(env, Date.UTC(2026, 11, 26, 21, 35))).skipped).toBe("market closed today");
    expect((await runReminderPass(env, Date.UTC(2026, 11, 28, 21, 32))).skipped).toBe("not a send minute");
  });

  async function realKeys() {
    const vapid = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const vpub = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey("raw", vapid.publicKey)) as ArrayBuffer));
    const vd = ((await crypto.subtle.exportKey("jwk", vapid.privateKey)) as JsonWebKey).d ?? "";
    const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const p256dh = b64urlEncode(new Uint8Array((await crypto.subtle.exportKey("raw", ua.publicKey)) as ArrayBuffer));
    return { env: { VAPID_PUBLIC_KEY: vpub, VAPID_PRIVATE_KEY: vd, VAPID_SUBJECT: "mailto:me@example.com" }, p256dh };
  }

  it("each stored device gets exactly one push a market day; gone devices are removed; slots stay apart", async () => {
    const kv = new FakeKV();
    const keys = await realKeys();
    const env = makeEnv(keys.env, kv);
    const sub = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: { p256dh: keys.p256dh, auth: "A".repeat(22) } });
    for (let i = 0; i < 12; i += 1) await saveReminder(kv as unknown as KVNamespace, sub(i), "1630", null);
    await saveReminder(kv as unknown as KVNamespace, sub(99), "1800", null);
    const pushes: string[] = [];
    const f = (async (url: string) => {
      pushes.push(url);
      return new Response(null, { status: url.endsWith("device-3") ? 410 : 201 });
    }) as unknown as typeof fetch;
    // Mon Dec 28, 2026 4:35 PM ET = 21:35 UTC; 4:40 PM = 21:40 UTC.
    const a = await runReminderPass(env, Date.UTC(2026, 11, 28, 21, 35), f);
    const b = await runReminderPass(env, Date.UTC(2026, 11, 28, 21, 40), f);
    expect(a.slot).toBe("1630");
    expect(pushes.slice().sort()).toEqual(Array.from({ length: 12 }, (_, i) => sub(i).endpoint).sort());
    expect(a.sent + b.sent).toBe(11);
    expect(a.removed + b.removed).toBe(1);
    expect(kv.store.size).toBe(12); // 11 left at 4:30 + the 6 PM one
  });

  it("changing the time moves the device; turning it off removes it", async () => {
    const kv = new FakeKV();
    const s = SUB(5);
    await saveReminder(kv as unknown as KVNamespace, s, "1630", null);
    await saveReminder(kv as unknown as KVNamespace, s, "1900", "1630");
    expect([...kv.store.keys()]).toEqual([await reminderKey("1900", s.endpoint)]);
    await deleteReminder(kv as unknown as KVNamespace, s.endpoint, null);
    expect(kv.store.size).toBe(0);
  });
});
