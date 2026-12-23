/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 23, 2026 assessment fixes: F44 (deletion stops billing first), F49 (deletion reaches the daily
// backups), F20 (payment vs access: unmatched events are kept + raised, and an on-demand Stripe check),
// F25 (server problems reach /admin/errors).
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetBillingLimiter, signPayload } from "../src/billing";
import { resetAccountLimiters } from "../src/accounts";
import { getUser } from "../src/auth";
import { backupDaysFor, readAccountBackup, runDailyBackup } from "../src/backups";
import { resetClientErrors, setMarkerStoreForTests } from "../src/client-errors";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.UTC(2026, 11, 23, 16, 0, 0);
const SECRET = "whsec_test_secret";
const ADMIN = "admin-token-for-tests-0123456789";
const STRIPE: Partial<Env> = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_BASE: "price_base", STRIPE_PRICE_ELITE: "price_elite", ADMIN_TOKEN: ADMIN };
const PASSWORD = "correct horse battery";

beforeEach(() => {
  resetBillingLimiter();
  resetAccountLimiters();
  resetClientErrors();
  setMarkerStoreForTests(undefined);
});

/** A small stateful Stripe: subscriptions per customer; cancellation can be made to fail. */
class FakeStripe {
  subs = new Map<string, { id: string; customer: string; status: string; price: string; metadata: Record<string, string>; created: number }>();
  failCancel: number | null = null;
  failList = false;
  calls: string[] = [];
  add(id: string, customer: string, opts: { status?: string; price?: string; uid?: string } = {}) {
    this.subs.set(id, { id, customer, status: opts.status ?? "active", price: opts.price ?? "price_elite", metadata: opts.uid ? { uid: opts.uid } : {}, created: Math.floor(NOW / 1000) - 100 });
  }
  view(s: { id: string; customer: string; status: string; price: string; metadata: Record<string, string>; created: number }) {
    return { id: s.id, object: "subscription", customer: s.customer, status: s.status, metadata: s.metadata, created: s.created, items: { data: [{ price: { id: s.price }, current_period_end: Math.floor(NOW / 1000) + 20 * 86_400 }] } };
  }
  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const p = url.pathname.replace(/^\/v1/, "");
    this.calls.push(`${method} ${p}`);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    const err = (status: number, message: string, code = "") => new Response(JSON.stringify({ error: { message, code } }), { status });
    if (url.hostname === "api.resend.com") return ok({ id: "email_1" });
    if (p === "/subscriptions" && method === "GET") {
      if (this.failList) return err(500, "Stripe is down");
      return ok({ data: [...this.subs.values()].filter((s) => s.customer === url.searchParams.get("customer")).map((s) => this.view(s)) });
    }
    if (p === "/subscriptions/search") {
      const uid = /metadata\['uid'\]:'([^']+)'/.exec(url.searchParams.get("query") ?? "")?.[1];
      return ok({ data: [...this.subs.values()].filter((s) => s.metadata.uid === uid).map((s) => this.view(s)) });
    }
    const m = p.match(/^\/subscriptions\/([^/]+)$/);
    if (m && method === "DELETE") {
      const sub = this.subs.get(m[1]!);
      if (!sub) return err(404, "No such subscription", "resource_missing");
      if (this.failCancel) return err(this.failCancel, "Cancellation refused");
      sub.status = "canceled";
      return ok(this.view(sub));
    }
    return err(599, `not mocked ${method} ${p}`);
  }) as typeof fetch;
}

const req = (path: string, init: { method?: string; body?: string; token?: string; headers?: Record<string, string> } = {}) =>
  new Request(`https://api.test${path}`, {
    method: init.method ?? "POST",
    headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.23", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) },
    body: init.body,
  });

async function call(env: Env, s: FakeStripe, path: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}, at = NOW) {
  const res = await handle(req(path, { method: init.method, token: init.token, headers: init.headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), env, ctx, s.fetch, at);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function webhook(env: Env, s: FakeStripe, event: Record<string, unknown>, at = NOW) {
  const payload = JSON.stringify({ created: Math.floor(at / 1000), ...event });
  const sig = await signPayload(SECRET, payload, Math.floor(at / 1000));
  const res = await handle(req("/billing/webhook", { body: payload, headers: { "Stripe-Signature": sig } }), env, ctx, s.fetch, at);
  return { status: res.status, body: (await res.json()) as any };
}

async function account(env: Env, email: string) {
  const res = await signUpAndVerify(env, { email, password: PASSWORD }, { now: NOW, ip: `203.0.113.${Math.floor(Math.random() * 200) + 1}` });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, uid: res.body.account.id as string };
}

/** An Elite subscriber (webhook-applied, as in production) with a cloud save. */
async function subscriber(env: Env, s: FakeStripe, email = "pat@example.com", cust = "cus_pat", sub = "sub_pat") {
  const a = await account(env, email);
  s.add(sub, cust, { uid: a.uid });
  const ev = await webhook(env, s, { id: `evt_${sub}`, type: "customer.subscription.created", data: { object: s.view(s.subs.get(sub)!) } });
  expect(ev.body.applied).toBe(true);
  const state = { version: 6, updatedAt: new Date(NOW).toISOString(), cash: 10_000, transactions: [], holdings: [] };
  expect((await call(env, s, "/account/state", { token: a.token, body: { payload: { state }, baseRevision: 0 } })).status).toBe(200);
  return a;
}

describe("F44: deleting an account stops billing first", () => {
  it("Stripe refuses the cancellation → nothing is deleted and the app is told billing is still pending", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const pat = await subscriber(env, s);
    s.failCancel = 402;
    const res = await call(env, s, "/auth/delete", { token: pat.token, body: { password: PASSWORD } });
    // Before the fix: 200 { ok: true } with the save gone and the payment link removed first.
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ billingPending: true });
    expect(res.body.ok).toBeUndefined();
    expect(s.subs.get("sub_pat")!.status).toBe("active");
    // Everything is still there: the account, its save, and the customer → account link.
    expect(await getUser(kv as unknown as KVNamespace, pat.uid)).not.toBeNull();
    expect(kv.store.has(`acct:state:${pat.uid}`)).toBe(true);
    expect(kv.store.get("billing:cust:cus_pat")).toBe(pat.uid);
    expect((await call(env, s, "/auth/me", { method: "GET", token: pat.token })).body.account.plan).toBe("elite");
  });

  it("Stripe unreachable or not configured → also no deletion", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const pat = await subscriber(env, s);
    s.failList = true;
    expect((await call(env, s, "/auth/delete", { token: pat.token, body: { password: PASSWORD } })).status).toBe(502);
    expect(await getUser(kv as unknown as KVNamespace, pat.uid)).not.toBeNull();
    const noKey = makeEnv({ ...STRIPE, STRIPE_SECRET_KEY: undefined }, kv);
    expect((await call(noKey, s, "/auth/delete", { token: pat.token, body: { password: PASSWORD } })).status).toBe(502);
    expect(await getUser(kv as unknown as KVNamespace, pat.uid)).not.toBeNull();
  });

  it("cancels every billable subscription on the customer (even one the record doesn't know) and confirms before deleting", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const pat = await subscriber(env, s);
    s.add("sub_extra", "cus_pat", { status: "past_due", price: "price_base" });
    s.add("sub_old", "cus_pat", { status: "canceled" });
    const res = await call(env, s, "/auth/delete", { token: pat.token, body: { password: PASSWORD } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, canceledSubscriptions: 2 });
    expect(s.subs.get("sub_pat")!.status).toBe("canceled");
    expect(s.subs.get("sub_extra")!.status).toBe("canceled");
    expect(s.calls.filter((c) => c.startsWith("DELETE"))).toHaveLength(2);
    expect(await getUser(kv as unknown as KVNamespace, pat.uid)).toBeNull();
    expect(kv.store.has("billing:cust:cus_pat")).toBe(false);
    // The cancellation's own webhook for the deleted account is expected, not an "unmatched payment".
    await webhook(env, s, { id: "evt_cancel", type: "customer.subscription.deleted", data: { object: s.view(s.subs.get("sub_pat")!) } });
    expect([...kv.store.keys()].some((k) => k.startsWith("billing:unmatched:"))).toBe(false);
  });

  it("a free account (never billed) deletes without calling Stripe", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const a = await account(env, "free@example.com");
    expect((await call(env, s, "/auth/delete", { token: a.token, body: { password: PASSWORD } })).status).toBe(200);
    expect(s.calls).toEqual([]);
  });
});

describe("F49: deletion reaches the daily backups", () => {
  it("cuts the account out of every backup day and blocks restoring it; other accounts are untouched", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const pat = await subscriber(env, s);
    const kim = await subscriber(env, s, "kim@example.com", "cus_kim", "sub_kim");
    for (let d = 2; d >= 0; d -= 1) await runDailyBackup(kv as unknown as KVNamespace, NOW - d * 86_400_000);
    expect(await backupDaysFor(kv as unknown as KVNamespace, pat.uid)).toHaveLength(3);
    expect((await call(env, s, "/auth/delete", { token: pat.token, body: { password: PASSWORD } })).status).toBe(200);
    // Before the fix the archive still returned the deleted account.
    expect(await backupDaysFor(kv as unknown as KVNamespace, pat.uid)).toEqual([]);
    for (const d of ["2026-12-21", "2026-12-22", "2026-12-23"]) expect(await readAccountBackup(kv as unknown as KVNamespace, pat.uid, d)).toBeNull();
    const raw = [...kv.store.entries()].filter(([k]) => k.startsWith("bk:") && !k.endsWith(":m")).map(([, v]) => v);
    expect(raw.length).toBeGreaterThan(0);
    for (const chunk of raw) {
      expect(chunk.includes(pat.uid)).toBe(false);
      expect(() => JSON.parse(chunk)).not.toThrow();
    }
    expect(kv.store.has(`bkgone:${pat.uid}`)).toBe(true);
    // Kim's copies are all still restorable.
    expect(await backupDaysFor(kv as unknown as KVNamespace, kim.uid)).toHaveLength(3);
    expect(((await readAccountBackup(kv as unknown as KVNamespace, kim.uid, "2026-12-23")) as any).state.payload.state.cash).toBe(10_000);
  });
});

describe("F20: payment vs access", () => {
  it("an access event that matches no price is kept for the owner and shows up in /admin/errors (F25)", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE, RESEND_API_KEY: "re_test" }, kv);
    const s = new FakeStripe();
    const a = await account(env, "lee@example.com");
    s.add("sub_lee", "cus_lee", { uid: a.uid, price: "price_unknown" });
    const ev = await webhook(env, s, { id: "evt_unknown", type: "customer.subscription.created", data: { object: s.view(s.subs.get("sub_lee")!) } });
    expect(ev.status).toBe(200);
    expect(ev.body.applied).toBe(false);
    expect(JSON.parse(kv.store.get("billing:unmatched:evt_unknown")!)).toMatchObject({ reason: "unknown-price", customer: "cus_lee" });
    const errors = await call(env, s, "/admin/errors", { method: "GET", headers: { Authorization: `Bearer ${ADMIN}` } });
    expect(errors.body.items.some((i: any) => i.path === "/worker/billing" && /not applied/.test(i.message))).toBe(true);
  });

  it("/billing/sync turns on a plan Stripe says is paid when the webhook never arrived (by uid, no customer link yet)", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const a = await account(env, "sam@example.com");
    s.add("sub_sam", "cus_sam", { uid: a.uid });
    expect((await call(env, s, "/auth/me", { method: "GET", token: a.token })).body.account.plan).toBe("free");
    const r = await call(env, s, "/billing/sync", { token: a.token, body: {} });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, changed: true, plan: "elite" });
    expect(r.body.account.plan).toBe("elite");
    expect(kv.store.get("billing:cust:cus_sam")).toBe(a.uid);
    // And the reverse: canceled in Stripe, webhook missed → back to Free on the next check.
    s.subs.get("sub_sam")!.status = "canceled";
    const r2 = await call(env, s, "/billing/sync", { token: a.token, body: {} }, NOW + 60_000);
    expect(r2.body).toMatchObject({ changed: true, plan: "free" });
  });

  it("/billing/sync ignores subscriptions tagged for another account", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    const a = await account(env, "una@example.com");
    s.add("sub_other", "cus_other", { uid: "u_someone_else" });
    const r = await call(env, s, "/billing/sync", { token: a.token, body: {} });
    expect(r.body).toMatchObject({ ok: true, changed: false, plan: "free" });
  });
});
