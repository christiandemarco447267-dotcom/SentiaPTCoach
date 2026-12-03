/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { applyStripeEvent, resetBillingLimiter, signPayload } from "../src/billing";
import { formatAmount, formatDate, invoicePriceIds, invoiceSubscriptionId, renewalEmail, renewalTime, sendRenewalReminder } from "../src/renewal";
import { getUser, putUser } from "../src/auth";
import { resetAccountLimiters } from "../src/accounts";
import { ctx, FakeKV, jsonRes, makeEnv, mockFetch, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("2026-12-03T17:00:00Z");
const SECRET = "whsec_test_secret";
const STRIPE: Partial<Env> = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_BASE: "price_base", STRIPE_PRICE_ELITE: "price_elite", RESEND_API_KEY: "re_test" };
const RENEW_AT = Math.floor(Date.parse("2026-12-10T15:00:00Z") / 1000);

beforeEach(() => {
  resetBillingLimiter();
  resetAccountLimiters();
});

// Invoice preview shaped like Stripe API 2025-03-31.basil (subscription under parent, price under pricing).
const upcoming = (over: Record<string, unknown> = {}) => ({
  object: "invoice",
  customer: "cus_r",
  customer_email: "billing-copy@example.com",
  amount_due: 1499,
  currency: "usd",
  next_payment_attempt: RENEW_AT,
  parent: { type: "subscription_details", subscription_details: { subscription: "sub_r" } },
  lines: { data: [{ period: { start: RENEW_AT, end: RENEW_AT + 30 * 86400 }, pricing: { price_details: { price: "price_elite" } } }] },
  ...over,
});

async function paidAccount(env: Env, kv: FakeKV, extra: Record<string, unknown> = {}) {
  const res = await signUpAndVerify(env, { email: "pat@example.com", password: "correct horse battery" }, { now: NOW });
  const uid = res.body.account.id as string;
  const k = kv as unknown as KVNamespace;
  const user = (await getUser(k, uid))!;
  user.billing = { plan: "elite", status: "active", customerId: "cus_r", subscriptionId: "sub_r", currentPeriodEnd: RENEW_AT * 1000, updatedAt: NOW, ...extra } as any;
  await putUser(k, user);
  await kv.put("billing:cust:cus_r", uid);
  return uid;
}

describe("renewal reminder helpers", () => {
  it("reads both old and basil invoice shapes", () => {
    expect(invoiceSubscriptionId({ subscription: "sub_old" })).toBe("sub_old");
    expect(invoiceSubscriptionId(upcoming())).toBe("sub_r");
    expect(invoicePriceIds({ lines: { data: [{ price: { id: "price_base" } }] } })).toEqual(["price_base"]);
    expect(invoicePriceIds(upcoming())).toEqual(["price_elite"]);
    expect(renewalTime(upcoming())).toBe(RENEW_AT);
    expect(renewalTime(upcoming({ next_payment_attempt: null }))).toBe(RENEW_AT);
    expect(formatAmount(499, "usd")).toBe("$4.99");
    expect(formatAmount(1499, "eur")).toBe("14.99 EUR");
    expect(formatDate(RENEW_AT)).toBe("December 10, 2026");
  });

  it("the email states plan, amount, date and how to manage or cancel", () => {
    const e = renewalEmail({ to: "a@b.co", name: "Pat <x>", plan: "base", amount: "$4.99", date: "December 10, 2026", link: "https://sentiacoach.com/app/settings/#plan" });
    expect(e.subject).toBe("Your Sentia Base plan renews on December 10, 2026");
    for (const part of ["$4.99", "December 10, 2026", "cancel", "https://sentiacoach.com/app/settings/#plan", "support@sentiacoach.com"]) {
      expect(e.text).toContain(part);
      expect(e.html).toContain(part);
    }
    expect(e.html).not.toContain("<x>");
  });
});

describe("invoice.upcoming → renewal email", () => {
  it("emails the account's address once per renewal through Resend", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    await paidAccount(env, kv);
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "em_1" })]]);
    const k = kv as unknown as KVNamespace;
    const r1 = await applyStripeEvent(env, k, { id: "evt_u1", type: "invoice.upcoming", data: { object: upcoming() } }, f);
    expect(r1).toMatchObject({ applied: true, reason: "renewal-reminder-sent" });
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]!.init?.body));
    expect(body.to).toEqual(["pat@example.com"]);
    expect(body.subject).toContain("Elite");
    expect(body.text).toContain("$14.99");
    expect(body.text).toContain("December 10, 2026");
    expect(body.from).toContain("sentiacoach.com");
    // A second event for the same period (e.g. Stripe re-sends with a new id) doesn't email again.
    const r2 = await applyStripeEvent(env, k, { id: "evt_u2", type: "invoice.upcoming", data: { object: upcoming() } }, f);
    expect(r2.reason).toBe("already-sent");
    expect(calls).toHaveLength(1);
  });

  it("skips plans set to cancel, $0 invoices, unknown prices and missing email setup", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    await paidAccount(env, kv, { cancelAtPeriodEnd: true });
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "em_1" })]]);
    const k = kv as unknown as KVNamespace;
    const pfp = (p: unknown) => (p === "price_elite" ? "elite" : p === "price_base" ? "base" : null) as any;
    expect((await sendRenewalReminder(env, k, upcoming(), pfp, f)).reason).toBe("canceling");
    expect((await sendRenewalReminder(env, k, upcoming({ amount_due: 0 }), pfp, f)).reason).toBe("nothing-due");
    expect((await sendRenewalReminder(env, k, upcoming({ lines: { data: [{ price: { id: "price_other" } }] } }), pfp, f)).reason).toBe("unknown-price");
    const noMail = makeEnv({ ...STRIPE, RESEND_API_KEY: undefined }, kv);
    expect((await sendRenewalReminder(noMail, k, upcoming(), pfp, f)).reason).toBe("email-off");
    expect(calls).toHaveLength(0);
  });

  it("falls back to the invoice's customer_email when no account is linked", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const { f, calls } = mockFetch([["api.resend.com", () => jsonRes({ id: "em_2" })]]);
    const r = await applyStripeEvent(env, kv as unknown as KVNamespace, { type: "invoice.upcoming", data: { object: upcoming({ customer: "cus_unlinked" }) } }, f);
    expect(r.applied).toBe(true);
    expect(JSON.parse(String(calls[0]!.init?.body)).to).toEqual(["billing-copy@example.com"]);
  });

  it("through the signed webhook: 200 when sent, 500 (so Stripe retries) when Resend refuses", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    await paidAccount(env, kv);
    const send = async (id: string, f: typeof fetch) => {
      const payload = JSON.stringify({ id, type: "invoice.upcoming", created: Math.floor(NOW / 1000), data: { object: upcoming() } });
      const sig = await signPayload(SECRET, payload, Math.floor(NOW / 1000));
      return handle(new Request("https://api.test/billing/webhook", { method: "POST", headers: { Origin: PAGES, "Stripe-Signature": sig }, body: payload }), env, ctx, f, NOW);
    };
    const failing = mockFetch([["api.resend.com", () => jsonRes({ message: "down" }, 500)]]);
    const bad = await send("evt_w1", failing.f);
    expect(bad.status).toBe(500);
    expect(kv.store.has("billing:evt:evt_w1")).toBe(false);
    const ok = mockFetch([["api.resend.com", () => jsonRes({ id: "em_3" })]]);
    const good = await send("evt_w1", ok.f);
    expect(good.status).toBe(200);
    expect(((await good.json()) as any).applied).toBe(true);
    expect(ok.calls).toHaveLength(1);
  });
});
