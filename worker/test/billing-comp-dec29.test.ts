/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
// Dec 29, 2026: complimentary access (BillingRecord.comp). Set only by the owner's admin script;
// Stripe can raise it or update the ids, never take it away.
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetBillingLimiter, signPayload } from "../src/billing";
import { resetAccountLimiters } from "../src/accounts";
import { getUser, putUser } from "../src/auth";
import { effectivePlan, mergeCompBilling, publicBilling, type BillingRecord } from "../src/plans";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.UTC(2026, 11, 30, 3, 40, 0); // Tue Dec 29, 2026 10:40 PM EST
const SECRET = "whsec_test_secret";
const STRIPE: Partial<Env> = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_BASE: "price_base", STRIPE_PRICE_ELITE: "price_elite" };

beforeEach(() => {
  resetBillingLimiter();
  resetAccountLimiters();
});

type Sub = { id: string; customer: string; status: string; price: string; created: number };
/** Stripe with a fixed list of subscriptions per customer; records every call. */
function fakeStripe(subs: Sub[]) {
  const calls: string[] = [];
  const view = (s: Sub) => ({ id: s.id, object: "subscription", customer: s.customer, status: s.status, metadata: {}, created: s.created, items: { data: [{ price: { id: s.price }, current_period_end: Math.floor(NOW / 1000) + 20 * 86_400 }] } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const p = url.pathname.replace(/^\/v1/, "");
    calls.push(`${method} ${p}`);
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (p === "/subscriptions" && method === "GET") return ok({ data: subs.filter((s) => s.customer === url.searchParams.get("customer")).map(view) });
    if (p === "/subscriptions/search") return ok({ data: [] });
    if (p === "/billing_portal/sessions") return ok({ url: "https://billing.stripe.com/p/session/x" });
    if (p === "/checkout/sessions") return ok({ url: "https://checkout.stripe.com/c/pay/cs_1" });
    return new Response("{}", { status: 599 });
  }) as typeof fetch;
  return { f, calls, subs, view };
}

const req = (path: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {}) =>
  new Request(`https://api.test${path}`, {
    method: init.method ?? "POST",
    headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.61", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

async function call(env: Env, f: typeof fetch, path: string, init: { method?: string; body?: unknown; token?: string } = {}, at = NOW) {
  const res = await handle(req(path, init), env, ctx, f, at);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

async function webhook(env: Env, f: typeof fetch, event: Record<string, unknown>, at = NOW) {
  const payload = JSON.stringify({ created: Math.floor(at / 1000), ...event });
  const sig = await signPayload(SECRET, payload, Math.floor(at / 1000));
  const res = await handle(new Request("https://api.test/billing/webhook", { method: "POST", headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.61", "Stripe-Signature": sig }, body: payload }), env, ctx, f, at);
  return { status: res.status, body: (await res.json()) as any };
}

/** The owner's case: an old canceled Base subscription, then comp Elite written by the admin script. */
async function compOwner(env: Env, kv: FakeKV) {
  const res = await signUpAndVerify(env, { email: "owner@example.com", password: "correct horse battery" }, { now: NOW, ip: "203.0.113.77" });
  expect(res.status).toBe(200);
  const uid = res.body.account.id as string;
  const k = kv as unknown as KVNamespace;
  const user = (await getUser(k, uid))!;
  user.billing = { plan: "elite", status: "active", comp: true, customerId: "cus_old", subscriptionId: "sub_old", updatedAt: NOW - 60_000 };
  await putUser(k, user);
  await kv.put("billing:cust:cus_old", uid);
  return { uid, token: res.body.token as string, k };
}

const oldBase: Sub = { id: "sub_old", customer: "cus_old", status: "canceled", price: "price_base", created: Math.floor(NOW / 1000) - 40 * 86_400 };

describe("comp billing: plans.ts", () => {
  const comp = (x: Partial<BillingRecord> = {}): BillingRecord => ({ plan: "elite", status: "active", comp: true, updatedAt: 1, ...x });
  it("effectivePlan honors comp (active, no period end) and publicBilling shows comp without ids or renewal", () => {
    expect(effectivePlan(comp(), NOW)).toBe("elite");
    expect(effectivePlan(comp(), NOW + 5 * 365 * 86_400_000)).toBe("elite");
    const pub = publicBilling(comp({ customerId: "cus_x", subscriptionId: "sub_x" }), NOW) as any;
    expect(pub).toEqual({ plan: "elite", status: "active", hasBilling: true, comp: true });
    expect(JSON.stringify(pub)).not.toMatch(/cus_x|sub_x|renewsAt|cancelAtPeriodEnd/);
    expect((publicBilling({ plan: "elite", status: "active", updatedAt: 1, currentPeriodEnd: NOW + 1000 }, NOW) as any).comp).toBeUndefined();
  });
  it("mergeCompBilling: canceled/deleted/incomplete never lowers it; an active paid sub raises plan and keeps comp", () => {
    const prev = comp({ customerId: "cus_old", subscriptionId: "sub_old" });
    for (const status of ["canceled", "incomplete", "incomplete_expired", "unpaid"]) {
      expect(mergeCompBilling(prev, { plan: "base", status, customerId: "cus_old", updatedAt: 5 })).toBe(prev);
    }
    const paidBase = mergeCompBilling(prev, { plan: "base", status: "active", customerId: "cus_new", subscriptionId: "sub_new", currentPeriodEnd: NOW, updatedAt: 9 });
    expect(paidBase).toEqual({ plan: "elite", status: "active", comp: true, customerId: "cus_new", subscriptionId: "sub_new", updatedAt: 9 });
    // Base comp + paid Elite → Elite while paid; back to exactly Base comp when that sub ends.
    const raised = mergeCompBilling(comp({ plan: "base" }), { plan: "elite", status: "trialing", customerId: "cus_e", subscriptionId: "sub_e", updatedAt: 3 });
    expect(raised).toMatchObject({ plan: "elite", compPlan: "base", comp: true });
    const ended = mergeCompBilling(raised, { plan: "elite", status: "canceled", customerId: "cus_e", subscriptionId: "sub_e", updatedAt: 4 });
    expect(ended).toEqual({ plan: "base", status: "active", comp: true, customerId: "cus_e", subscriptionId: "sub_e", updatedAt: 4 });
    // No comp: Stripe's record as is.
    const plain: BillingRecord = { plan: "base", status: "canceled", updatedAt: 2 };
    expect(mergeCompBilling({ plan: "elite", status: "active", updatedAt: 1 }, plain)).toBe(plain);
  });
});

describe("comp billing: Stripe can't take it away", () => {
  it("POST /billing/sync with only the old canceled Base subscription keeps comp Elite (no write)", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { uid, token, k } = await compOwner(env, kv);
    const before = kv.store.get(`acct:user:${uid}`);
    const s = fakeStripe([oldBase]);
    const r = await call(env, s.f, "/billing/sync", { token, body: {} });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, changed: false, plan: "elite" });
    expect(r.body.account.billing).toEqual({ plan: "elite", status: "active", hasBilling: true, comp: true });
    expect(kv.store.get(`acct:user:${uid}`)).toBe(before);
    expect((await getUser(k, uid))!.billing).toMatchObject({ plan: "elite", status: "active", comp: true });
  });

  it("webhooks: deleted / incomplete / canceled updates leave comp Elite; an active paid sub updates ids and keeps comp", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { uid, k } = await compOwner(env, kv);
    const s = fakeStripe([]);
    const sub = (status: string, price = "price_base", id = "sub_old", customer = "cus_old") => ({ ...s.view({ id, customer, status, price, created: Math.floor(NOW / 1000) }), metadata: { uid } });
    await webhook(env, s.f, { id: "evt_del", type: "customer.subscription.deleted", data: { object: sub("canceled") } });
    await webhook(env, s.f, { id: "evt_inc", type: "customer.subscription.updated", data: { object: sub("incomplete") } }, NOW + 1000);
    await webhook(env, s.f, { id: "evt_chk", type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: uid, customer: "cus_old", subscription: "sub_x", payment_status: "unpaid", metadata: { uid, plan: "base" } } } }, NOW + 2000);
    let b = (await getUser(k, uid))!.billing!;
    expect(b).toMatchObject({ plan: "elite", status: "active", comp: true, subscriptionId: "sub_old" });
    expect(b.currentPeriodEnd).toBeUndefined();
    expect(effectivePlan(b, NOW + 400 * 86_400_000)).toBe("elite");
    // An active paid Base subscription: new ids recorded, plan stays Elite, comp stays.
    await webhook(env, s.f, { id: "evt_paid", type: "customer.subscription.updated", data: { object: sub("active", "price_base", "sub_new", "cus_new") } }, NOW + 3000);
    b = (await getUser(k, uid))!.billing!;
    expect(b).toMatchObject({ plan: "elite", status: "active", comp: true, customerId: "cus_new", subscriptionId: "sub_new" });
    expect(kv.store.get("billing:cust:cus_new")).toBe(uid);
    // …and when that paid sub is canceled later, comp Elite remains.
    await webhook(env, s.f, { id: "evt_paid_del", type: "customer.subscription.deleted", data: { object: sub("canceled", "price_base", "sub_new", "cus_new") } }, NOW + 4000);
    expect((await getUser(k, uid))!.billing).toMatchObject({ plan: "elite", status: "active", comp: true });
  });

  it("checkout answers 'You have complimentary Elite' (no Stripe call); the portal still opens with a customer id", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { token } = await compOwner(env, kv);
    const s = fakeStripe([oldBase]);
    for (const plan of ["elite", "base"]) {
      const r = await call(env, s.f, "/billing/checkout", { token, body: { plan } });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ comp: true });
      expect(r.body.error).toContain("You have complimentary Elite");
    }
    expect(s.calls.some((c) => c.includes("/checkout/sessions"))).toBe(false);
    const portal = await call(env, s.f, "/billing/portal", { token, body: {} });
    expect(portal.status).toBe(200);
    expect(portal.body.url).toContain("billing.stripe.com");
  });

  it("/auth/me shows comp, never the Stripe ids", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { token } = await compOwner(env, kv);
    const me = await call(env, fakeStripe([]).f, "/auth/me", { method: "GET", token });
    expect(me.body.account.plan).toBe("elite");
    expect(me.body.account.billing).toEqual({ plan: "elite", status: "active", hasBilling: true, comp: true });
    expect(JSON.stringify(me.body)).not.toMatch(/cus_old|sub_old/);
  });
});
