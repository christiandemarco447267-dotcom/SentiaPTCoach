// F30 (Dec 23, 2026): one paying customer, end to end, from the app's side. The app's own sign-up and
// billing code (sentia-accounts.ts, billing-client.ts, plans.ts) talks to the real Worker in-process;
// only Stripe and the email service are stand-ins. The plan must change only when a correctly signed
// Stripe webhook arrives, never because the app opened Checkout.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { existsSync } from "node:fs";
import { endSentiaSession, currentToken, getSessionSnapshot, signUpWithPassword, verifyEmail } from "./sentia-accounts";
import { BillingError, isStripeUrl, openBillingPortal, refreshAccountPlan, startCheckout, syncAccountPlan } from "./billing-client";
import { planFromAccount } from "./plans";
import { workerTestGate } from "./worker-test-gate";

type Handle = (req: Request, env: Record<string, unknown>, ctx: unknown, f: typeof fetch, now: number) => Promise<Response>;
type Sign = (secret: string, payload: string, t: number) => Promise<string>;
const workerDir = path.resolve(__dirname, "..", "..", "worker", "src");
const workerDeps = existsSync(path.resolve(workerDir, "..", "node_modules", "@simplewebauthn", "server"));
const withWorker = workerTestGate(workerDeps);

const WHSEC = "whsec_app_test"; // test-only signing secret, not a real one
class MemKV {
  store = new Map<string, string>();
  async get(key: string, type?: string) {
    const v = this.store.get(key);
    if (v === undefined) return null;
    return type === "json" ? JSON.parse(v) : v;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list({ prefix = "" }: { prefix?: string }) {
    return { keys: [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true, cursor: "" };
  }
}

let handle: Handle;
let signPayload: Sign;
let env: Record<string, unknown>;
let kv: MemKV;
let lastCode = "";
/** What the Worker asked Stripe (method + path + form body). */
let stripeCalls: { method: string; path: string; body: string }[] = [];
/** The subscription Stripe "has" for this customer (read by /billing/sync). */
let stripeSub: Record<string, unknown> | null = null;
const realFetch = globalThis.fetch;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Everything the Worker sends out: the email service and a stand-in for Stripe's API. */
const outbound = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const body = typeof init?.body === "string" ? init.body : "";
  if (url.hostname === "api.resend.com") {
    lastCode = (JSON.parse(body || "{}") as { text?: string }).text?.match(/Your code: (\d{6})/)?.[1] ?? lastCode;
    return json({ id: "email_1" });
  }
  if (url.hostname === "api.stripe.com") {
    const method = init?.method ?? "GET";
    stripeCalls.push({ method, path: url.pathname + url.search, body });
    if (method === "POST" && url.pathname === "/v1/checkout/sessions") return json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    if (method === "POST" && url.pathname === "/v1/billing_portal/sessions") return json({ id: "bps_1", url: "https://billing.stripe.com/p/session/test_1" });
    if (method === "GET" && url.pathname.startsWith("/v1/subscriptions/search")) return json({ object: "search_result", data: stripeSub ? [stripeSub] : [], has_more: false });
    if (method === "GET" && url.pathname.startsWith("/v1/subscriptions/")) return stripeSub ? json(stripeSub) : json({ error: { message: "No such subscription" } }, 404);
    if (method === "GET" && url.pathname === "/v1/subscriptions") return json({ object: "list", data: stripeSub ? [stripeSub] : [], has_more: false });
    if (method === "GET" && url.pathname.startsWith("/v1/customers/")) return json({ id: url.pathname.split("/").pop(), object: "customer" });
    return json({ error: { message: `unexpected Stripe call ${method} ${url.pathname}` } }, 400);
  }
  return json({ error: "unexpected outbound call" }, 500);
}) as typeof fetch;

async function postWebhook(event: unknown, secret = WHSEC) {
  const payload = JSON.stringify(event);
  const sig = await signPayload(secret, payload, Math.floor(Date.now() / 1000));
  const res = await handle(
    new Request("https://api.sentiacoach.com/billing/webhook", { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": sig }, body: payload }),
    env,
    { waitUntil() {} },
    outbound,
    Date.now(),
  );
  return res.status;
}

beforeEach(async () => {
  stripeCalls = [];
  stripeSub = null;
  if (!workerDeps) return;
  ({ handle } = (await import(path.join(workerDir, "index.ts"))) as { handle: Handle });
  ({ signPayload } = (await import(path.join(workerDir, "billing.ts"))) as { signPayload: Sign });
  const accounts = (await import(path.join(workerDir, "accounts.ts"))) as { resetAccountLimiters: () => void };
  accounts.resetAccountLimiters();
  const billing = (await import(path.join(workerDir, "billing.ts"))) as { resetBillingLimiter?: () => void };
  billing.resetBillingLimiter?.();
  kv = new MemKV();
  env = {
    SENTIA_KV: kv,
    RESEND_API_KEY: "re_test",
    ALLOWED_ORIGINS: "https://sentiacoach.com",
    STRIPE_SECRET_KEY: "sk_test_app", // test stand-in; every Stripe call goes to `outbound` above
    STRIPE_WEBHOOK_SECRET: WHSEC,
    STRIPE_PRICE_BASE: "price_base_test",
    STRIPE_PRICE_ELITE: "price_elite_test",
  };
  // The app's fetch reaches the Worker in-process, as the sentiacoach.com site would.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    headers.set("Origin", "https://sentiacoach.com");
    headers.set("CF-Connecting-IP", "203.0.113.30");
    return handle(new Request(url, { method: init?.method, headers, body: init?.body }), env, { waitUntil() {} }, outbound, Date.now());
  }) as typeof fetch;
  await endSentiaSession();
});

after(() => {
  globalThis.fetch = realFetch;
});

async function signUp(email: string) {
  const pending = await signUpWithPassword({ email, password: "a long passphrase 42", name: "Pat", remember: false });
  assert.equal(pending.email, email);
  assert.match(lastCode, /^\d{6}$/, "the confirmation email carried a code");
  const account = await verifyEmail({ email, code: lastCode, remember: false });
  assert.ok(currentToken(), "verifying signs the person in");
  return account;
}

test("F30: a new customer signs up, pays through Checkout and gets the plan only from Stripe's signed webhook", withWorker, async () => {
  const account = await signUp("payer@example.com");
  assert.equal(planFromAccount(account), "free");

  // Checkout: the app gets Stripe's hosted page; the Worker asked Stripe for a subscription session
  // for the right price, tied to this account.
  const url = await startCheckout("base");
  assert.ok(isStripeUrl(url), url);
  const created = stripeCalls.find((c) => c.method === "POST" && c.path === "/v1/checkout/sessions");
  assert.ok(created, "a Checkout session was created");
  const form = new URLSearchParams(created.body);
  assert.equal(form.get("mode"), "subscription");
  assert.equal(form.get("line_items[0][price]"), "price_base_test");
  assert.equal(form.get("client_reference_id"), account.id);

  // Opening Checkout grants nothing.
  assert.equal(planFromAccount(await refreshAccountPlan()), "free");

  // A forged (wrongly signed) "paid" event is refused and changes nothing.
  const paid = {
    id: "evt_app_paid",
    type: "checkout.session.completed",
    created: Math.floor(Date.now() / 1000),
    data: { object: { mode: "subscription", client_reference_id: account.id, customer: "cus_app", subscription: "sub_app", payment_status: "paid", metadata: { uid: account.id, plan: "base" } } },
  };
  assert.equal(await postWebhook(paid, "whsec_wrong"), 400);
  assert.equal(planFromAccount(await refreshAccountPlan()), "free");

  // Stripe's signed event: the app sees Base on its next read.
  assert.equal(await postWebhook(paid), 200);
  const after = await refreshAccountPlan();
  assert.equal(planFromAccount(after), "base");
  assert.equal(planFromAccount(getSessionSnapshot().session?.account), "base", "the signed-in session shows the new plan");
  assert.ok(!JSON.stringify(after).includes("cus_app"), "Stripe ids never reach the app");

  // Already paying: a second Checkout is refused and the app is pointed at the billing portal.
  await assert.rejects(startCheckout("elite"), (e: unknown) => e instanceof BillingError && e.kind === "use-portal");
  const portal = await openBillingPortal();
  assert.ok(isStripeUrl(portal), portal);

  // Upgrade in the portal → Stripe's signed subscription update → Elite.
  const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400;
  stripeSub = { id: "sub_app", object: "subscription", customer: "cus_app", status: "active", current_period_end: periodEnd, metadata: { uid: account.id }, items: { data: [{ price: { id: "price_elite_test" }, current_period_end: periodEnd }] } };
  assert.equal(await postWebhook({ id: "evt_app_up", type: "customer.subscription.updated", created: Math.floor(Date.now() / 1000) + 5, data: { object: stripeSub } }), 200);
  assert.equal(planFromAccount(await refreshAccountPlan()), "elite");

  // The app's "check with Stripe" path agrees with Stripe and keeps Elite.
  const before = stripeCalls.length;
  assert.equal(planFromAccount(await syncAccountPlan()), "elite");
  assert.ok(stripeCalls.slice(before).some((c) => c.method === "GET" && c.path.startsWith("/v1/subscriptions")), "the plan check asked Stripe");

  // Cancelled at Stripe → back to Free (signed event).
  stripeSub = { ...stripeSub, status: "canceled" };
  assert.equal(await postWebhook({ id: "evt_app_cancel", type: "customer.subscription.deleted", created: Math.floor(Date.now() / 1000) + 10, data: { object: stripeSub } }), 200);
  assert.equal(planFromAccount(await refreshAccountPlan()), "free");
});

test("F30: signed out, the app never opens Checkout and the Worker refuses it (401)", withWorker, async () => {
  await assert.rejects(startCheckout("base"), (e: unknown) => e instanceof BillingError && e.kind === "signed-out");
  const res = await fetch("https://api.sentiacoach.com/billing/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan: "base" }) });
  assert.equal(res.status, 401);
  assert.equal(stripeCalls.length, 0, "Stripe was never asked");
});

test("F30: an unsigned webhook is refused (400) and grants nothing", withWorker, async () => {
  const account = await signUp("unsigned@example.com");
  const res = await fetch("https://api.sentiacoach.com/billing/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "evt_x", type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: account.id, customer: "cus_x", subscription: "sub_x", metadata: { uid: account.id, plan: "elite" } } } }),
  });
  assert.equal(res.status, 400);
  assert.equal(planFromAccount(await refreshAccountPlan()), "free");
});
