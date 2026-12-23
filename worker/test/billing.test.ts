/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/index";
import { applyStripeEvent, formEncode, planForPrice, resetBillingLimiter, signPayload, STRIPE_API_VERSION, stripeConfigured, verifyStripeSignature } from "../src/billing";
import { effectivePlan, GRACE_MS, type BillingRecord } from "../src/plans";
import { getUser } from "../src/auth";
import { coachLimitFor } from "../src/coach-limits";
import { buildProviderRequest, resolveProvider, systemPromptFor, SYSTEM_PROMPT } from "../src/coach";
import { resetAccountLimiters } from "../src/accounts";
import { ctx, FakeKV, makeEnv, mockFetch, PAGES, signUpAndVerify, sseStream } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("2026-12-01T16:00:00Z");
const SECRET = "whsec_test_secret";
const STRIPE: Partial<Env> = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_BASE: "price_base", STRIPE_PRICE_ELITE: "price_elite" };

beforeEach(() => {
  resetBillingLimiter();
  resetAccountLimiters();
});

const req = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  new Request(`https://api.test${path}`, { method: init.method ?? "POST", headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.7", ...(init.headers ?? {}) }, body: init.body });

async function webhook(env: Env, event: unknown, opts: { secret?: string; at?: number } = {}) {
  const payload = JSON.stringify(event);
  const sig = await signPayload(opts.secret ?? SECRET, payload, Math.floor((opts.at ?? NOW) / 1000));
  return handle(req("/billing/webhook", { body: payload, headers: { "Stripe-Signature": sig } }), env, ctx, fetch, NOW);
}

async function newAccount(env: Env, email = "pat@example.com") {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery" }, { now: NOW });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, uid: res.body.account.id as string, account: res.body.account };
}

const subEvent = (id: string, type: string, sub: Record<string, unknown>, createdS = Math.floor(NOW / 1000)) => ({ id, type, created: createdS, data: { object: { object: "subscription", ...sub } } });

describe("plans", () => {
  it("only live subscriptions unlock paid features", () => {
    const b = (x: Partial<BillingRecord>): BillingRecord => ({ plan: "elite", status: "active", updatedAt: 0, ...x });
    expect(effectivePlan(undefined)).toBe("free");
    expect(effectivePlan(b({}))).toBe("elite");
    expect(effectivePlan(b({ plan: "base", status: "trialing" }))).toBe("base");
    expect(effectivePlan(b({ status: "past_due" }))).toBe("elite");
    expect(effectivePlan(b({ status: "canceled" }))).toBe("free");
    expect(effectivePlan(b({ status: "incomplete" }))).toBe("free");
    expect(effectivePlan(b({ currentPeriodEnd: NOW - GRACE_MS - 1 }), NOW)).toBe("free");
    expect(effectivePlan(b({ currentPeriodEnd: NOW - 1000 }), NOW)).toBe("elite");
  });
  it("new accounts start on free and /auth/me says so", async () => {
    const env = makeEnv();
    const { account } = await newAccount(env);
    expect(account.plan).toBe("free");
    expect(account.billing).toMatchObject({ plan: "free", hasBilling: false });
  });
});

describe("Stripe webhook signature", () => {
  it("accepts a valid signature and rejects tampering, wrong secret, and old timestamps", async () => {
    const payload = '{"id":"evt_1"}';
    const t = Math.floor(NOW / 1000);
    const header = await signPayload(SECRET, payload, t);
    expect(await verifyStripeSignature(payload, header, SECRET, NOW)).toBe(true);
    expect(await verifyStripeSignature(payload + " ", header, SECRET, NOW)).toBe(false);
    expect(await verifyStripeSignature(payload, header, "whsec_other", NOW)).toBe(false);
    expect(await verifyStripeSignature(payload, header, SECRET, NOW + 301_000)).toBe(false);
    expect(await verifyStripeSignature(payload, null, SECRET, NOW)).toBe(false);
    expect(await verifyStripeSignature(payload, "t=abc,v1=zz", SECRET, NOW)).toBe(false);
    // Stripe can send several v1 signatures during secret rotation: any match is fine.
    const two = `t=${t},v1=${"0".repeat(64)},${header.split(",")[1]}`;
    expect(await verifyStripeSignature(payload, two, SECRET, NOW)).toBe(true);
  });

  it("the route refuses unsigned events and changes nothing", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { uid } = await newAccount(env);
    const event = subEvent("evt_forged", "customer.subscription.updated", { id: "sub_1", customer: "cus_1", status: "active", metadata: { uid }, items: { data: [{ price: { id: "price_elite" } }] } });
    const res = await handle(req("/billing/webhook", { body: JSON.stringify(event), headers: { "Stripe-Signature": "t=1,v1=" + "a".repeat(64) } }), env, ctx, fetch, NOW);
    expect(res.status).toBe(400);
    expect(effectivePlan((await getUser(kv as unknown as KVNamespace, uid))?.billing)).toBe("free");
  });
});

describe("Stripe webhook → plan", () => {
  it("checkout completed, then subscription updates/downgrades/cancels change the plan", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { uid, token } = await newAccount(env);
    const t0 = Math.floor(NOW / 1000);

    let res = await webhook(env, { id: "evt_a", type: "checkout.session.completed", created: t0, data: { object: { mode: "subscription", client_reference_id: uid, customer: "cus_9", subscription: "sub_9", payment_status: "paid", metadata: { uid, plan: "base" } } } });
    expect(res.status).toBe(200);
    let user = await getUser(kv as unknown as KVNamespace, uid);
    expect(effectivePlan(user?.billing, NOW)).toBe("base");
    expect(kv.store.get("billing:cust:cus_9")).toBe(uid);

    // /auth/me reflects it (and never leaks Stripe ids)
    const me = await handle(req("/auth/me", { method: "GET", headers: { Authorization: `Bearer ${token}` } }), env, ctx, fetch, NOW);
    const meBody = (await me.json()) as any;
    expect(meBody.account.plan).toBe("base");
    expect(JSON.stringify(meBody)).not.toContain("cus_9");

    // Upgrade to Elite in the portal (subscription found by customer id; no metadata needed)
    res = await webhook(env, subEvent("evt_b", "customer.subscription.updated", { id: "sub_9", customer: "cus_9", status: "active", current_period_end: t0 + 30 * 86400, items: { data: [{ price: { id: "price_elite" } }] } }, t0 + 10));
    user = await getUser(kv as unknown as KVNamespace, uid);
    expect(effectivePlan(user?.billing, NOW)).toBe("elite");

    // An older, late-arriving event doesn't roll it back
    await webhook(env, subEvent("evt_old", "customer.subscription.updated", { id: "sub_9", customer: "cus_9", status: "active", items: { data: [{ price: { id: "price_base" } }] } }, t0 + 5));
    user = await getUser(kv as unknown as KVNamespace, uid);
    expect(user?.billing?.plan).toBe("elite");

    // Duplicate delivery is ignored
    const dup = (await (await webhook(env, subEvent("evt_b", "customer.subscription.updated", { id: "sub_9", customer: "cus_9", status: "active", items: { data: [{ price: { id: "price_elite" } }] } }, t0 + 10))).json()) as any;
    expect(dup.duplicate).toBe(true);

    // Cancelled → free
    await webhook(env, subEvent("evt_c", "customer.subscription.deleted", { id: "sub_9", customer: "cus_9", status: "canceled", items: { data: [{ price: { id: "price_elite" } }] } }, t0 + 20));
    user = await getUser(kv as unknown as KVNamespace, uid);
    expect(effectivePlan(user?.billing, NOW)).toBe("free");
  });

  it("ignores unknown prices, unknown accounts and other event types", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const k = kv as unknown as KVNamespace;
    expect((await applyStripeEvent(env, k, { type: "invoice.created", data: { object: {} } })).reason).toBe("ignored-type");
    expect((await applyStripeEvent(env, k, { type: "invoice.paid", data: { object: {} } })).reason).toBe("no-account");
    expect((await applyStripeEvent(env, k, subEvent("e", "customer.subscription.updated", { customer: "cus_none", items: { data: [{ price: { id: "price_elite" } }] } }))).reason).toBe("no-account");
    const { uid } = await newAccount(env);
    expect((await applyStripeEvent(env, k, subEvent("e2", "customer.subscription.updated", { customer: "c", metadata: { uid }, status: "active", items: { data: [{ price: { id: "price_other" } }] } }))).reason).toBe("unknown-price");
    expect(planForPrice(env, "price_base")).toBe("base");
    expect(planForPrice(env, "")).toBeNull();
  });
});

describe("/billing routes", () => {
  it("answer 503 'launching soon' when Stripe isn't configured (no bypass)", async () => {
    const env = makeEnv();
    expect(stripeConfigured(env)).toBe(false);
    expect(stripeConfigured(makeEnv({ ...STRIPE, STRIPE_PRICE_ELITE: "" }))).toBe(false);
    for (const p of ["/billing/checkout", "/billing/portal", "/billing/webhook"]) {
      const res = await handle(req(p, { body: "{}" }), env, ctx, fetch, NOW);
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).launchingSoon).toBe(true);
    }
    const health = (await (await handle(req("/health", { method: "GET" }), env, ctx, fetch, NOW)).json()) as any;
    expect(health.billing).toBe(false);
  });

  it("checkout needs a signed-in account and creates a subscription Checkout session", async () => {
    const env = makeEnv({ ...STRIPE });
    expect((await handle(req("/billing/checkout", { body: JSON.stringify({ plan: "base" }) }), env, ctx, fetch, NOW)).status).toBe(401);
    const { token, uid } = await newAccount(env);
    const { f, calls } = mockFetch([["api.stripe.com/v1/checkout/sessions", () => new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_1" }), { status: 200 })]]);
    const bad = await handle(req("/billing/checkout", { body: JSON.stringify({ plan: "gold" }), headers: { Authorization: `Bearer ${token}` } }), env, ctx, f, NOW);
    expect(bad.status).toBe(400);
    const res = await handle(req("/billing/checkout", { body: JSON.stringify({ plan: "elite", returnBase: "https://evil.example" }), headers: { Authorization: `Bearer ${token}` } }), env, ctx, f, NOW);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).url).toContain("checkout.stripe.com");
    const body = decodeURIComponent(String(calls[0]?.init?.body));
    expect(body).toContain("mode=subscription");
    expect(body).toContain("line_items[0][price]=price_elite");
    expect(body).toContain(`client_reference_id=${uid}`);
    expect(body).toContain("subscription_data[metadata][uid]=" + uid);
    // The auto-renewal disclosure sits next to the pay button.
    expect(body).toContain("custom_text[submit][message]=Your Sentia plan renews automatically every month");
    expect(body).not.toContain("evil.example");
    expect(new Headers(calls[0]?.init?.headers).get("Authorization")).toBe("Bearer sk_test_x");
    // Managed Payments accounts need 2025-03-31.basil or newer for Checkout
    expect(new Headers(calls[0]?.init?.headers).get("Stripe-Version")).toBe(STRIPE_API_VERSION);
    expect(STRIPE_API_VERSION >= "2025-03-31").toBe(true);
  });

  it("a Stripe error answers a friendly 502 (no Stripe details leak to the browser)", async () => {
    const env = makeEnv({ ...STRIPE });
    const { token } = await newAccount(env);
    const { f } = mockFetch([["api.stripe.com/v1/checkout/sessions", () => new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "Managed Payments is not supported on API version 2024-06-20." } }), { status: 400 })]]);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handle(req("/billing/checkout", { body: JSON.stringify({ plan: "base" }), headers: { Authorization: `Bearer ${token}` } }), env, ctx, f, NOW);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("Managed Payments");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("portal needs an existing Stripe customer", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { token, uid } = await newAccount(env);
    const auth = { Authorization: `Bearer ${token}` };
    expect((await handle(req("/billing/portal", { body: "{}", headers: auth }), env, ctx, fetch, NOW)).status).toBe(400);
    await webhook(env, { id: "evt_p", type: "checkout.session.completed", created: Math.floor(NOW / 1000), data: { object: { mode: "subscription", client_reference_id: uid, customer: "cus_p", subscription: "sub_p", payment_status: "paid", metadata: { plan: "base" } } } });
    const { f, calls } = mockFetch([["billing_portal/sessions", () => new Response(JSON.stringify({ url: "https://billing.stripe.com/p/session/x" }))]]);
    const res = await handle(req("/billing/portal", { body: "{}", headers: auth }), env, ctx, f, NOW);
    expect(res.status).toBe(200);
    expect(String(calls[0]?.init?.body)).toContain("customer=cus_p");
    // Already paying: checkout points to the portal instead of a second subscription
    const again = await handle(req("/billing/checkout", { body: JSON.stringify({ plan: "elite" }), headers: auth }), env, ctx, f, NOW);
    expect(again.status).toBe(409);
  });

  it("form-encodes nested fields the way Stripe expects", () => {
    expect(formEncode({ a: 1, b: { c: "x y" }, d: [{ e: 2 }], skip: undefined })).toBe("a=1&b%5Bc%5D=x%20y&d%5B0%5D%5Be%5D=2");
  });
});

describe("AI coach by plan", () => {
  const okStream = () => mockFetch([["api.openai.com", () => new Response(sseStream(['data: {"choices":[{"delta":{"content":"ok"}}]}']))]]);
  const ask = (token?: string, ip = "203.0.113.50") =>
    req("/coach", { body: JSON.stringify({ question: "How am I doing?", context: "" }), headers: { "CF-Connecting-IP": ip, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });

  it("guests and free accounts get 5 a day, enforced on the server", async () => {
    const env = makeEnv({ OPENAI_API_KEY: "k" });
    const { f } = okStream();
    const guest: number[] = [];
    for (let i = 0; i < 6; i += 1) guest.push((await handle(ask(undefined, "203.0.113.1"), env, ctx, f, NOW + i * 20_000)).status);
    expect(guest).toEqual([200, 200, 200, 200, 200, 429]);
    const { token } = await newAccount(env);
    const statuses: number[] = [];
    let last: Response | null = null;
    for (let i = 0; i < 6; i += 1) {
      last = await handle(ask(token, "203.0.113.2"), env, ctx, f, NOW + i * 20_000);
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    const body = (await last!.json()) as any;
    expect(body).toMatchObject({ limitReached: true, plan: "free", limit: 5, upgrade: true });
    const usage = (await (await handle(req("/coach/usage", { method: "GET", headers: { Authorization: `Bearer ${token}`, "CF-Connecting-IP": "203.0.113.2" } }), env, ctx, f, NOW)).json()) as any;
    expect(usage).toEqual({ plan: "free", used: 5, limit: 5, siteLimit: 2000, guestSiteLimit: 1000 });
  });

  it("paid accounts are unlimited (fair-use ceiling) and Elite uses the stronger model and longer answers", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ OPENAI_API_KEY: "k", COACH_PROVIDER: "openai", COACH_MODEL_ELITE: "gpt-strong", ...STRIPE }, kv);
    const { token, uid } = await newAccount(env);
    await webhook(env, subEvent("evt_e", "customer.subscription.created", { id: "sub_e", customer: "cus_e", status: "active", metadata: { uid }, items: { data: [{ price: { id: "price_elite" } }] } }));
    const { f, calls } = okStream();
    const statuses: number[] = [];
    let res: Response | null = null;
    for (let i = 0; i < 8; i += 1) {
      res = await handle(ask(token, "203.0.113.3"), env, ctx, f, NOW + i * 10_000);
      statuses.push(res.status);
    }
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(res!.headers.get("X-Coach-Plan")).toBe("elite");
    expect(res!.headers.get("X-Coach-Model")).toBe("gpt-strong");
    const sent = JSON.parse(String(calls[0]?.init?.body));
    expect(sent.model).toBe("gpt-strong");
    expect(sent.max_completion_tokens).toBe(900);
    expect(sent.messages[0].content).toContain("ELITE MEMBER");
    expect(coachLimitFor(env, "base")).toBe(200);
  });

  it("model + prompt helpers", () => {
    expect(resolveProvider({ OPENAI_API_KEY: "k", COACH_PROVIDER: "openai", COACH_MODEL_ELITE: "big" }, "base")?.model).not.toBe("big");
    expect(resolveProvider({ OPENAI_API_KEY: "k", COACH_PROVIDER: "openai", COACH_MODEL_ELITE: "big" }, "elite")?.model).toBe("big");
    expect(systemPromptFor("free")).toBe(SYSTEM_PROMPT);
    expect(systemPromptFor("elite")).toContain("Never tell the user to buy, sell");
    const a = JSON.parse(String(buildProviderRequest("anthropic", "m", "k", { question: "q", context: "" }, { maxTokens: 900 }).init.body));
    expect(a.max_tokens).toBe(900);
  });
});
