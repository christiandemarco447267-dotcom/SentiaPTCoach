import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import {
  ALERTS_PER_DAY,
  browserFamily,
  processReport,
  resetClientErrors,
  scrub,
  setMarkerStoreForTests,
  signature,
  validateReport,
  type ErrorReport,
} from "../src/client-errors";
import { FakeKV, jsonRes, makeEnv, mockFetch, PAGES } from "./helpers";

const NOW = Date.parse("2026-12-20T20:00:00Z");
const ADMIN = "admin-token-0123456789abcdef";
const UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function report(over: Partial<ErrorReport> = {}): ErrorReport {
  return {
    kind: "error",
    message: "TypeError: Cannot read properties of undefined (reading 'price')",
    stack: "TypeError: x\n    at render (https://sentiacoach.com/_next/static/chunks/app-1a2b3c4d5e6f.js:1:2345)",
    path: "/app/portfolio/",
    release: "abc1234",
    browser: "Safari · iOS",
    account: null,
    test: false,
    ...over,
  };
}

beforeEach(() => {
  resetClientErrors();
  setMarkerStoreForTests(undefined);
});

describe("report validation and privacy", () => {
  it("scrubs emails, long numbers, tokens and query strings", () => {
    const s = scrub("fail for jane.doe@example.com id 12345678 key sk_live_abcdefghijklmnopqrstu at https://x.com/a?token=zzz");
    expect(s).not.toContain("jane.doe");
    expect(s).not.toContain("12345678");
    expect(s).not.toContain("abcdefghijklmnop");
    expect(s).not.toContain("token=zzz");
  });
  it("keeps only the browser family, a clean path and a hashed account id", () => {
    const v = validateReport({ kind: "error", message: "Boom", stack: "", path: "/app/trade/?q=1", account: "not-a-hash", release: "r1" }, UA_IPHONE);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.report.browser).toBe("Safari · iOS");
    expect(v.report.path).toBe("/");
    expect(v.report.account).toBeNull();
    expect(browserFamily("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36")).toBe("Chrome · Android");
  });
  it("ignores noise and rejects junk", () => {
    expect(validateReport({ kind: "error", message: "ResizeObserver loop limit exceeded" }, null)).toEqual({ ok: false, ignored: true });
    expect(validateReport({ kind: "nope", message: "x" }, null).ok).toBe(false);
    expect(validateReport(null, null).ok).toBe(false);
  });
  it("gives the same signature to the same bug across numbers and build hashes", async () => {
    const a = await signature(report({ message: "Failed at row 12", stack: "at f (https://sentiacoach.com/_next/static/chunks/page-aaaaaaaa11.js:1:10)" }));
    const b = await signature(report({ message: "Failed at row 99", stack: "at f (https://sentiacoach.com/_next/static/chunks/page-bbbbbbbb22.js:1:99)" }));
    const c = await signature(report({ message: "Other failure" }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("alerts", () => {
  it("emails once per signature per hour, with at most 2 KV writes per alert", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ RESEND_API_KEY: "re_test", ADMIN_TOKEN: ADMIN }, kv);
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "e1" })]]);
    const r1 = await processReport(env, report(), NOW, "https://api.test", f);
    expect(r1.alerted).toBe(true);
    expect(kv.writes).toBe(2);
    const sent = JSON.parse(String(calls[0]?.init?.body)) as { to: string[]; subject: string; text: string };
    expect(sent.to).toEqual(["christian@sentiacoach.com"]);
    expect(sent.subject).toContain("App error");
    expect(sent.subject).not.toContain("TEST");

    for (let i = 1; i <= 20; i += 1) await processReport(env, report(), NOW + i * 1000, "https://api.test", f);
    expect(calls.filter((c) => c.url.includes("resend")).length).toBe(1);
    expect(kv.writes).toBe(2); // counted in memory, no write storm

    // Another instance (fresh memory) in the same hour: the KV marker stops a repeat email.
    resetClientErrors();
    await processReport(env, report(), NOW + 30 * 60_000, "https://api.test", f);
    expect(calls.filter((c) => c.url.includes("resend")).length).toBe(1);
  });

  it("marks test alerts in the subject", async () => {
    const env = makeEnv({ RESEND_API_KEY: "re_test" });
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "e1" })]]);
    const v = validateReport({ kind: "error", message: "SENTIA TEST: alert path check", stack: "" }, UA_IPHONE);
    if (!v.ok) throw new Error("invalid");
    await processReport(env, v.report, NOW, "https://api.test", f);
    const sent = JSON.parse(String(calls[0]?.init?.body)) as { subject: string };
    expect(sent.subject.startsWith("[Sentia] TEST ·")).toBe(true);
  });

  it("caps alert emails per day", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ RESEND_API_KEY: "re_test" }, kv);
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "e" })]]);
    for (let i = 0; i < ALERTS_PER_DAY + 5; i += 1) {
      await processReport(env, report({ message: `Distinct bug ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}` }), NOW + i, "https://api.test", f);
    }
    expect(calls.filter((c) => c.url.includes("resend")).length).toBe(ALERTS_PER_DAY);
  });

  it("does not email without a Resend key (summary still kept)", async () => {
    const kv = new FakeKV();
    const env = makeEnv({}, kv);
    const { f, calls } = mockFetch([]);
    const r = await processReport(env, report(), NOW, "https://api.test", f);
    expect(r.alerted).toBe(false);
    expect(calls).toHaveLength(0);
    expect(kv.store.has("err:summary")).toBe(true);
  });
});

describe("routes", () => {
  it("accepts a text/plain report from the site and shows it to the admin only", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ADMIN_TOKEN: ADMIN, RESEND_API_KEY: "re_test" }, kv);
    const { f } = mockFetch([["api.resend.com", () => jsonRes({ id: "e" })]]);
    const pendingWork: Promise<unknown>[] = [];
    const myCtx = { waitUntil: (p: Promise<unknown>) => void pendingWork.push(p) };
    const res = await handle(
      new Request("https://api.test/client-error", {
        method: "POST",
        headers: { Origin: PAGES, "Content-Type": "text/plain", "User-Agent": UA_IPHONE },
        body: JSON.stringify({ kind: "boundary", message: "Render failed", stack: "at Holdings (https://sentiacoach.com/_next/static/chunks/x.js:1:1)", path: "/app/portfolio/", account: "0123456789abcdef" }),
      }),
      env,
      myCtx,
      f,
      NOW,
    );
    expect(res.status).toBe(202);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(PAGES);
    await Promise.all(pendingWork);

    const denied = await handle(new Request("https://api.test/admin/errors"), env, myCtx, f, NOW);
    expect(denied.status).toBe(401);
    const ok = await handle(new Request("https://api.test/admin/errors", { headers: { Authorization: `Bearer ${ADMIN}` } }), env, myCtx, f, NOW + 1000);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { last24h: { reports: number }; alertsToday: number; items: { message: string; browser: string; accounts: number }[] };
    expect(body.last24h.reports).toBe(1);
    expect(body.alertsToday).toBe(1);
    expect(body.items[0]).toMatchObject({ message: "Render failed", browser: "Safari · iOS", accounts: 1 });
    expect(JSON.stringify(body)).not.toContain("0123456789abcdef");
  });

  it("rate-limits one network", async () => {
    const env = makeEnv();
    let last = 0;
    for (let i = 0; i < 12; i += 1) {
      const r = await handle(
        new Request("https://api.test/client-error", { method: "POST", headers: { "CF-Connecting-IP": "7.7.7.7" }, body: JSON.stringify({ kind: "error", message: `e${i}` }) }),
        env,
        { waitUntil: () => undefined },
        fetch,
        NOW,
      );
      last = r.status;
    }
    expect(last).toBe(429);
  });
});
