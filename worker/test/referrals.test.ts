/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/index";
import { resetBillingLimiter, signPayload } from "../src/billing";
import { resetAccountLimiters } from "../src/accounts";
import {
  canonicalEmail,
  FRIEND_COUPON,
  newCode,
  normalizeCode,
  resetCouponCheck,
  resetReferralLimiter,
  REWARD_CAP_PER_YEAR,
  REWARD_COUPON,
  summarize,
  type ReferralStats,
} from "../src/referrals";
import { ctx, FakeKV, makeEnv, PAGES, signUpAndVerify } from "./helpers";
import type { Env } from "../src/env";

const NOW = Date.parse("2026-12-21T15:00:00Z");
const SECRET = "whsec_ref_secret";
const STRIPE: Partial<Env> = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PRICE_BASE: "price_base", STRIPE_PRICE_ELITE: "price_elite" };

beforeEach(() => {
  resetBillingLimiter();
  resetAccountLimiters();
  resetReferralLimiter();
  resetCouponCheck();
});

/** Just enough of Stripe for the referral flow, with state. */
class FakeStripe {
  coupons = new Set([FRIEND_COUPON, REWARD_COUPON]);
  customersByEmail = new Map<string, string[]>();
  subsByCustomer = new Map<string, string[]>();
  subs = new Map<string, { id: string; status: string; discounts: { id: string; coupon: string }[]; fingerprint?: string; cancel_at_period_end?: boolean }>();
  invoicePI = new Map<string, string>();
  piFingerprint = new Map<string, string>();
  sessions: Record<string, string>[] = [];
  failCheckoutWithDiscount = false;
  n = 0;
  calls: string[] = [];

  addSub(customer: string, id: string, fingerprint?: string) {
    this.subs.set(id, { id, status: "active", discounts: [], fingerprint });
    this.subsByCustomer.set(customer, [...(this.subsByCustomer.get(customer) ?? []), id]);
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const p = url.pathname.replace(/^\/v1/, "");
    this.calls.push(`${method} ${p}`);
    const form = Object.fromEntries(new URLSearchParams(typeof init?.body === "string" ? init.body : ""));
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    const err = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status });
    let m: RegExpMatchArray | null;
    if ((m = p.match(/^\/coupons\/(.+)$/))) return this.coupons.has(m[1]!) ? ok({ id: m[1], valid: true }) : err(404, "No such coupon");
    if (p === "/customers") return ok({ data: (this.customersByEmail.get(url.searchParams.get("email") ?? "") ?? []).map((id) => ({ id })) });
    if (p === "/subscriptions" && method === "GET") return ok({ data: (this.subsByCustomer.get(url.searchParams.get("customer") ?? "") ?? []).map((id) => ({ id })) });
    if (p === "/checkout/sessions") {
      if (form["discounts[0][coupon]"] && (this.failCheckoutWithDiscount || !this.coupons.has(form["discounts[0][coupon]"]))) return err(400, "No such coupon");
      this.sessions.push(form);
      return ok({ url: `https://checkout.stripe.com/c/pay/cs_test_${this.sessions.length}` });
    }
    if ((m = p.match(/^\/subscriptions\/([^/]+)$/))) {
      const sub = this.subs.get(m[1]!);
      if (!sub) return err(404, "No such subscription");
      if (method === "POST") {
        const next: { id: string; coupon: string }[] = [];
        for (let i = 0; i < 5; i += 1) {
          const keep = form[`discounts[${i}][discount]`];
          const add = form[`discounts[${i}][coupon]`];
          if (keep) {
            const d = sub.discounts.find((x) => x.id === keep);
            if (d) next.push(d);
          }
          if (add) {
            if (next.some((d) => d.coupon === add)) return err(400, "The same coupon(s) cannot be applied multiple times.");
            next.push({ id: `di_${++this.n}`, coupon: add });
          }
        }
        sub.discounts = next;
      }
      const expandPm = url.searchParams.getAll("expand[]").includes("default_payment_method");
      return ok({
        id: sub.id,
        status: sub.status,
        cancel_at_period_end: sub.cancel_at_period_end ?? false,
        discounts: sub.discounts.map((d) => ({ id: d.id, source: { coupon: d.coupon } })),
        ...(expandPm ? { default_payment_method: sub.fingerprint ? { card: { fingerprint: sub.fingerprint } } : null } : {}),
      });
    }
    if (p === "/invoice_payments") {
      const pi = this.invoicePI.get(url.searchParams.get("invoice") ?? "");
      return ok({ data: pi ? [{ status: "paid", payment: { type: "payment_intent", payment_intent: pi } }] : [] });
    }
    if ((m = p.match(/^\/payment_intents\/(.+)$/))) return ok({ id: m[1], latest_charge: { payment_method_details: { type: "card", card: { fingerprint: this.piFingerprint.get(m[1]!) } } } });
    return err(599, `not mocked ${method} ${p}`);
  }) as typeof fetch;
}

const req = (path: string, init: { method?: string; body?: string; token?: string; headers?: Record<string, string> } = {}) =>
  new Request(`https://api.test${path}`, {
    method: init.method ?? "POST",
    headers: { Origin: PAGES, "CF-Connecting-IP": "198.51.100.9", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) },
    body: init.body,
  });

async function account(env: Env, email: string) {
  const res = await signUpAndVerify(env, { email, password: "correct horse battery" }, { now: NOW, ip: `203.0.113.${Math.floor(Math.random() * 200) + 1}` });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, uid: res.body.account.id as string, email };
}

async function call(env: Env, s: FakeStripe, path: string, init: { method?: string; body?: unknown; token?: string } = {}, at = NOW) {
  const res = await handle(req(path, { method: init.method, token: init.token, body: init.body === undefined ? undefined : JSON.stringify(init.body) }), env, ctx, s.fetch, at);
  return { status: res.status, body: (await res.json()) as any };
}

async function webhook(env: Env, s: FakeStripe, event: Record<string, unknown>, at = NOW) {
  const payload = JSON.stringify({ created: Math.floor(at / 1000), ...event });
  const sig = await signPayload(SECRET, payload, Math.floor(at / 1000));
  const res = await handle(req("/billing/webhook", { body: payload, headers: { "Stripe-Signature": sig } }), env, ctx, s.fetch, at);
  return { status: res.status, body: (await res.json()) as any };
}

/** The friend completes Checkout: what Stripe sends us (subscription + first paid invoice). */
async function friendPays(env: Env, s: FakeStripe, friend: { uid: string }, opts: { customer: string; sub: string; invoice: string; pi: string; fp: string; ref?: string; at?: number; price?: string }) {
  const at = opts.at ?? NOW;
  s.addSub(opts.customer, opts.sub, opts.fp);
  s.invoicePI.set(opts.invoice, opts.pi);
  s.piFingerprint.set(opts.pi, opts.fp);
  const meta = { uid: friend.uid, plan: "elite", ...(opts.ref ? { ref: opts.ref } : {}) };
  await webhook(env, s, { id: `evt_cs_${opts.sub}`, type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: friend.uid, customer: opts.customer, subscription: opts.sub, payment_status: "paid", metadata: meta } } }, at);
  return webhook(env, s, {
    id: `evt_inv_${opts.invoice}`,
    type: "invoice.paid",
    data: {
      object: {
        id: opts.invoice,
        customer: opts.customer,
        billing_reason: "subscription_create",
        amount_paid: 1059,
        parent: { type: "subscription_details", subscription_details: { subscription: opts.sub, metadata: meta } },
        lines: { data: [{ pricing: { type: "price_details", price_details: { price: opts.price ?? "price_elite" } } }] },
        total_discount_amounts: [{ amount: 500, discount: "di_friend" }],
      },
    },
  }, at);
}

/** Give an account an active paid subscription (as the webhook would). */
async function subscribe(env: Env, s: FakeStripe, user: { uid: string }, customer: string, sub: string, fp: string, plan = "elite", at = NOW) {
  s.addSub(customer, sub, fp);
  await webhook(env, s, { id: `evt_cs_${sub}`, type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: user.uid, customer, subscription: sub, payment_status: "paid", metadata: { uid: user.uid, plan } } } }, at);
}

const statsOf = async (kv: FakeKV, uid: string): Promise<ReferralStats> => JSON.parse(kv.store.get(`ref:stats:${uid}`) ?? '{"v":1,"invited":0,"rewards":[]}');

describe("referral helpers", () => {
  it("codes are 7 unambiguous characters; input is forgiving", () => {
    const c = newCode();
    expect(c).toMatch(/^[2-9A-HJKMNP-Z]{7}$/);
    expect(normalizeCode(` ${c.toLowerCase().slice(0, 3)}-${c.slice(3)} `)).toBe(c);
    expect(normalizeCode("ABC0EF1")).toBeNull(); // 0 and 1 are never used
    expect(normalizeCode("SHORT")).toBeNull();
    expect(normalizeCode(42)).toBeNull();
  });
  it("codes skip biased bytes (>= 248) so every letter is equally likely", () => {
    const feed = [255, 248, 0, 30, 31, 247, 249, 62, 1, 2, 3, 4, 5, 6];
    let pos = 0;
    const code = newCode((n) => Uint8Array.from({ length: n }, () => feed[pos++ % feed.length]!));
    // 255, 248 and 249 are skipped; 0→"2", 30→"Z", 31→"2", 247→"Z" (247 % 31 = 30), 62→"2", 1→"3", 2→"4"
    expect(code).toBe("2Z2Z234");
  });
  it("canonical email folds +tags, case and Gmail dots", () => {
    expect(canonicalEmail("Pat.Smith+sentia@GMAIL.com")).toBe("patsmith@gmail.com");
    expect(canonicalEmail("p.a.t@googlemail.com")).toBe("pat@gmail.com");
    expect(canonicalEmail("pat.smith+x@example.com")).toBe("pat.smith@example.com");
  });
});

describe("/referrals routes", () => {
  it("need a signed-in account; /me creates one stable code and link", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    expect((await call(env, s, "/referrals/me", { method: "GET" })).status).toBe(401);
    const a = await account(env, "ana@example.com");
    const me = await call(env, s, "/referrals/me", { method: "GET", token: a.token });
    expect(me.status).toBe(200);
    expect(me.body.code).toMatch(/^[2-9A-HJKMNP-Z]{7}$/);
    expect(me.body.url).toBe(`https://sentiacoach.com/invite/?c=${me.body.code}`);
    expect(me.body).toMatchObject({ active: true, invited: 0, earned: 0, cap: REWARD_CAP_PER_YEAR, remainingThisYear: REWARD_CAP_PER_YEAR, friendDiscountCents: 500, rewardCents: 500, referredBy: null });
    const writes = kv.writes;
    const again = await call(env, s, "/referrals/me", { method: "GET", token: a.token });
    expect(again.body.code).toBe(me.body.code);
    expect(kv.writes).toBe(writes); // reading again writes nothing
  });

  it("stays inactive ('coming soon') until both coupons exist in Stripe", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    s.coupons.delete(REWARD_COUPON);
    const a = await account(env, "ana@example.com");
    expect((await call(env, s, "/referrals/me", { method: "GET", token: a.token })).body.active).toBe(false);
  });

  it("claim: valid code once; refuses own code, same mailbox, bad codes, switching, and existing customers", async () => {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const ana = await account(env, "ana.lee@gmail.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code as string;
    expect((await call(env, s, "/referrals/claim", { token: ana.token, body: { code } })).body.reason).toBe("self");
    const anaAlias = await account(env, "analee+2@gmail.com");
    expect((await call(env, s, "/referrals/claim", { token: anaAlias.token, body: { code } })).body.reason).toBe("self");
    const ben = await account(env, "ben@example.com");
    expect((await call(env, s, "/referrals/claim", { token: ben.token, body: { code: "ZZZZZZZ" } })).status).toBe(404);
    expect((await call(env, s, "/referrals/claim", { token: ben.token, body: { code: "nope" } })).status).toBe(400);
    const ok = await call(env, s, "/referrals/claim", { token: ben.token, body: { code: code.toLowerCase() } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, code, discount: { plan: "elite", amountOffCents: 500 } });
    expect((await call(env, s, "/referrals/claim", { token: ben.token, body: { code } })).body.already).toBe(true);
    const cleo = await account(env, "cleo@example.com");
    const cleoCode = (await call(env, s, "/referrals/me", { method: "GET", token: cleo.token })).body.code;
    expect((await call(env, s, "/referrals/claim", { token: ben.token, body: { code: cleoCode } })).body.reason).toBe("already-referred");
    expect((await statsOf(kv, ana.uid)).invited).toBe(1);
    // An account that has subscribed before can't claim.
    const dee = await account(env, "dee@example.com");
    await subscribe(env, s, dee, "cus_dee", "sub_dee", "fp_dee", "base");
    expect((await call(env, s, "/referrals/claim", { token: dee.token, body: { code } })).body.reason).toBe("not-new");
    const benMe = await call(env, s, "/referrals/me", { method: "GET", token: ben.token });
    expect(benMe.body.referredBy).toEqual({ code, discountAvailable: true });
  });
});

describe("checkout with an invite", () => {
  it("adds the $5 friend coupon to a new friend's Elite checkout (not Base), and hides the promo box", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    const ana = await account(env, "ana@example.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code;
    const ben = await account(env, "ben@example.com");
    // Code rides along with checkout (saved on the device before sign-up).
    const base = await call(env, s, "/billing/checkout", { token: ben.token, body: { plan: "base", ref: code } });
    expect(base.status).toBe(200);
    expect(s.sessions[0]!["discounts[0][coupon]"]).toBeUndefined();
    expect(s.sessions[0]!.allow_promotion_codes).toBe("true");
    const elite = await call(env, s, "/billing/checkout", { token: ben.token, body: { plan: "elite" } });
    expect(elite.status).toBe(200);
    const sess = s.sessions[1]!;
    expect(sess["discounts[0][coupon]"]).toBe(FRIEND_COUPON);
    expect(sess.allow_promotion_codes).toBeUndefined();
    expect(sess["metadata[ref]"]).toBe(ana.uid);
    expect(sess["subscription_data[metadata][ref]"]).toBe(ana.uid);
    expect(sess["subscription_data[metadata][ref_code]"]).toBe(code);
  });

  it("no friend discount when the email already has a Stripe subscription", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    const ana = await account(env, "ana@example.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code;
    const ben = await account(env, "ben@example.com");
    await call(env, s, "/referrals/claim", { token: ben.token, body: { code } });
    s.customersByEmail.set("ben@example.com", ["cus_old"]);
    s.subsByCustomer.set("cus_old", ["sub_old_canceled"]);
    await call(env, s, "/billing/checkout", { token: ben.token, body: { plan: "elite" } });
    expect(s.sessions[0]!["discounts[0][coupon]"]).toBeUndefined();
    expect(s.sessions[0]!["metadata[ref]"]).toBeUndefined();
  });

  it("F52: when Stripe refuses the advertised coupon, no full-price checkout opens silently; the friend chooses", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    const ana = await account(env, "ana@example.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code;
    const cleo = await account(env, "cleo@example.com");
    await call(env, s, "/referrals/claim", { token: cleo.token, body: { code } });
    s.failCheckoutWithDiscount = true;
    const res = await call(env, s, "/billing/checkout", { token: cleo.token, body: { plan: "elite" } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ discountUnavailable: true });
    expect(res.body.url).toBeUndefined();
    // Before the fix a second checkout without the coupon (and without the referral) was created here.
    expect(s.sessions).toHaveLength(0);
    // The friend explicitly continues at the regular price.
    const full = await call(env, s, "/billing/checkout", { token: cleo.token, body: { plan: "elite", skipDiscount: true } });
    expect(full.status).toBe(200);
    expect(s.sessions.at(-1)!["discounts[0][coupon]"]).toBeUndefined();
    expect(s.sessions.at(-1)!.allow_promotion_codes).toBe("true");
    // Once Stripe takes the coupon again, the discount is back on.
    s.failCheckoutWithDiscount = false;
    const again = await call(env, s, "/billing/checkout", { token: cleo.token, body: { plan: "elite" } });
    expect(again.status).toBe(200);
    expect(s.sessions.at(-1)!["discounts[0][coupon]"]).toBe(FRIEND_COUPON);
  });

  it("F52: an invite whose eligibility Stripe can't confirm right now doesn't silently become a full-price checkout", async () => {
    const env = makeEnv({ ...STRIPE });
    const s = new FakeStripe();
    const ana = await account(env, "ana@example.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code;
    const dee = await account(env, "dee@example.com");
    await call(env, s, "/referrals/claim", { token: dee.token, body: { code } });
    const down = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/v1/customers")) return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
      return s.fetch(input, init);
    }) as typeof fetch;
    const res = await handle(req("/billing/checkout", { token: dee.token, body: JSON.stringify({ plan: "elite" }) }), env, ctx, down, NOW);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).discountUnavailable).toBe(true);
    expect(s.sessions).toHaveLength(0);
  });
});

describe("rewards (webhook)", () => {
  async function setup() {
    const kv = new FakeKV();
    const env = makeEnv({ ...STRIPE }, kv);
    const s = new FakeStripe();
    const ana = await account(env, "ana@example.com");
    const code = (await call(env, s, "/referrals/me", { method: "GET", token: ana.token })).body.code as string;
    return { kv, env, s, ana, code };
  }
  const friend = async (env: Env, s: FakeStripe, code: string, email: string) => {
    const f = await account(env, email);
    expect((await call(env, s, "/referrals/claim", { token: f.token, body: { code } })).status).toBe(200);
    return f;
  };

  it("friend's first paid Elite invoice puts a once-off $5 coupon on the referrer's subscription; extra rewards wait for the next bill", async () => {
    const { kv, env, s, ana, code } = await setup();
    await subscribe(env, s, ana, "cus_ana", "sub_ana", "fp_ana");
    const ben = await friend(env, s, code, "ben@example.com");
    const r = await friendPays(env, s, ben, { customer: "cus_ben", sub: "sub_ben", invoice: "in_ben1", pi: "pi_ben1", fp: "fp_ben", ref: ana.uid });
    expect(r.status).toBe(200);
    expect(r.body.applied).toBe(true);
    expect(s.subs.get("sub_ana")!.discounts.map((d) => d.coupon)).toEqual([REWARD_COUPON]);
    let st = await statsOf(kv, ana.uid);
    expect(st.rewards).toHaveLength(1);
    expect(st.rewards[0]).toMatchObject({ status: "applied", friend: ben.uid, subscriptionId: "sub_ana", pi: "pi_ben1" });
    // Same event again (Stripe retry) and a later invoice of the same friend: no second reward.
    await friendPays(env, s, ben, { customer: "cus_ben", sub: "sub_ben", invoice: "in_ben1", pi: "pi_ben1", fp: "fp_ben", ref: ana.uid });
    await webhook(env, s, { id: "evt_ben_inv2", type: "invoice.paid", data: { object: { id: "in_ben2", customer: "cus_ben", billing_reason: "subscription_cycle", amount_paid: 1589, parent: { subscription_details: { subscription: "sub_ben", metadata: { uid: ben.uid, plan: "elite", ref: ana.uid } } }, lines: { data: [{ pricing: { price_details: { price: "price_elite" } } }] } } } });
    expect((await statsOf(kv, ana.uid)).rewards).toHaveLength(1);

    // Second friend: Ana's subscription already holds a reward coupon → waits.
    const cleo = await friend(env, s, code, "cleo@example.com");
    await friendPays(env, s, cleo, { customer: "cus_cleo", sub: "sub_cleo", invoice: "in_cleo1", pi: "pi_cleo1", fp: "fp_cleo", ref: ana.uid });
    st = await statsOf(kv, ana.uid);
    expect(st.rewards.map((x) => x.status)).toEqual(["applied", "pending"]);
    expect(s.subs.get("sub_ana")!.discounts).toHaveLength(1);

    // Ana's bill is paid using the first reward → it's used, and the waiting one goes on.
    const used = s.subs.get("sub_ana")!.discounts[0]!.id;
    s.subs.get("sub_ana")!.discounts = []; // Stripe removes a once-off discount after the invoice
    await webhook(env, s, { id: "evt_ana_cycle", type: "invoice.paid", data: { object: { id: "in_ana2", customer: "cus_ana", billing_reason: "subscription_cycle", amount_paid: 1090, parent: { subscription_details: { subscription: "sub_ana", metadata: { uid: ana.uid, plan: "elite" } } }, total_discount_amounts: [{ amount: 500, discount: used }] } } });
    st = await statsOf(kv, ana.uid);
    expect(st.rewards.map((x) => x.status)).toEqual(["used", "applied"]);
    expect(s.subs.get("sub_ana")!.discounts.map((d) => d.coupon)).toEqual([REWARD_COUPON]);
    const me = await call(env, s, "/referrals/me", { method: "GET", token: ana.token });
    expect(me.body).toMatchObject({ invited: 2, earned: 2, used: 1, onNextBill: 1, waiting: 0, remainingThisYear: REWARD_CAP_PER_YEAR - 2 });
  });

  it("banks the reward when the referrer has no paid plan, then adds it once they subscribe", async () => {
    const { kv, env, s, ana, code } = await setup();
    const ben = await friend(env, s, code, "ben@example.com");
    await friendPays(env, s, ben, { customer: "cus_ben", sub: "sub_ben", invoice: "in_ben1", pi: "pi_ben1", fp: "fp_ben", ref: ana.uid });
    expect((await statsOf(kv, ana.uid)).rewards[0]!.status).toBe("pending");
    await subscribe(env, s, ana, "cus_ana", "sub_ana", "fp_ana", "base");
    await webhook(env, s, { id: "evt_ana_first", type: "invoice.paid", data: { object: { id: "in_ana1", customer: "cus_ana", billing_reason: "subscription_create", amount_paid: 529, parent: { subscription_details: { subscription: "sub_ana", metadata: { uid: ana.uid, plan: "base" } } }, lines: { data: [{ pricing: { price_details: { price: "price_base" } } }] } } } });
    expect((await statsOf(kv, ana.uid)).rewards[0]!.status).toBe("applied");
    expect(s.subs.get("sub_ana")!.discounts.map((d) => d.coupon)).toEqual([REWARD_COUPON]);
  });

  it("no reward for Base, for a checkout without the referral, for the same card, or past the yearly cap", async () => {
    const { kv, env, s, ana, code } = await setup();
    await subscribe(env, s, ana, "cus_ana", "sub_ana", "fp_shared");
    const ben = await friend(env, s, code, "ben@example.com");
    await friendPays(env, s, ben, { customer: "cus_ben", sub: "sub_ben", invoice: "in_b", pi: "pi_b", fp: "fp_b", ref: ana.uid, price: "price_base" });
    const cleo = await friend(env, s, code, "cleo@example.com");
    await friendPays(env, s, cleo, { customer: "cus_cleo", sub: "sub_cleo", invoice: "in_c", pi: "pi_c", fp: "fp_c" }); // no ref metadata
    expect((await statsOf(kv, ana.uid)).rewards).toHaveLength(0);
    const dee = await friend(env, s, code, "dee@example.com");
    const res = await friendPays(env, s, dee, { customer: "cus_dee", sub: "sub_dee", invoice: "in_d", pi: "pi_d", fp: "fp_shared", ref: ana.uid });
    expect(res.status).toBe(200);
    const st = await statsOf(kv, ana.uid);
    expect(st.rewards[0]).toMatchObject({ status: "blocked", reason: "same-card" });
    expect(s.subs.get("sub_ana")!.discounts).toHaveLength(0);

    // Cap: 12 counted rewards in the last 365 days → the 13th is recorded as capped.
    st.rewards = Array.from({ length: REWARD_CAP_PER_YEAR }, (_, i) => ({ id: `in_old${i}`, friend: `u_old${i}`, at: NOW - i * 86_400_000, status: "used" as const, updatedAt: NOW }));
    kv.store.set(`ref:stats:${ana.uid}`, JSON.stringify(st));
    const eve = await friend(env, s, code, "eve@example.com");
    await friendPays(env, s, eve, { customer: "cus_eve", sub: "sub_eve", invoice: "in_e", pi: "pi_e", fp: "fp_e", ref: ana.uid });
    const after = await statsOf(kv, ana.uid);
    expect(after.rewards.at(-1)).toMatchObject({ status: "capped", reason: "yearly-cap" });
    expect(summarize(after, NOW).remainingThisYear).toBe(0);
    // A year later the old ones no longer count.
    expect(summarize(after, NOW + 366 * 86_400_000).remainingThisYear).toBe(REWARD_CAP_PER_YEAR);
  });

  it("a refund or chargeback within 14 days takes back an unused reward; after 14 days it stays", async () => {
    const { kv, env, s, ana, code } = await setup();
    await subscribe(env, s, ana, "cus_ana", "sub_ana", "fp_ana");
    const ben = await friend(env, s, code, "ben@example.com");
    await friendPays(env, s, ben, { customer: "cus_ben", sub: "sub_ben", invoice: "in_ben1", pi: "pi_ben1", fp: "fp_ben", ref: ana.uid });
    expect(s.subs.get("sub_ana")!.discounts).toHaveLength(1);
    const partial = await webhook(env, s, { id: "evt_ref0", type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_ben1", refunded: false, amount_refunded: 0 } } }, NOW + 86_400_000);
    expect(partial.body.applied).toBe(false);
    const r = await webhook(env, s, { id: "evt_ref1", type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_ben1", refunded: true, amount_refunded: 1059 } } }, NOW + 2 * 86_400_000);
    expect(r.body.applied).toBe(true);
    expect(s.subs.get("sub_ana")!.discounts).toHaveLength(0);
    expect((await statsOf(kv, ana.uid)).rewards[0]).toMatchObject({ status: "reversed" });

    // Dispute on another friend, but 15 days later: outside the window, reward stays.
    const cleo = await friend(env, s, code, "cleo@example.com");
    await friendPays(env, s, cleo, { customer: "cus_cleo", sub: "sub_cleo", invoice: "in_cleo1", pi: "pi_cleo1", fp: "fp_cleo", ref: ana.uid });
    const late = await webhook(env, s, { id: "evt_dp1", type: "charge.dispute.created", data: { object: { id: "dp_1", payment_intent: "pi_cleo1" } } }, NOW + 15 * 86_400_000);
    expect(late.body.applied).toBe(false);
    expect((await statsOf(kv, ana.uid)).rewards.at(-1)!.status).toBe("applied");
    // A dispute in time on a reward that was already used: marked reversed, nothing clawed back.
    const dee = await friend(env, s, code, "dee@example.com");
    s.subs.get("sub_ana")!.discounts = [];
    await friendPays(env, s, dee, { customer: "cus_dee", sub: "sub_dee", invoice: "in_dee1", pi: "pi_dee1", fp: "fp_dee", ref: ana.uid });
    s.subs.get("sub_ana")!.discounts = []; // used on a bill already
    const dp = await webhook(env, s, { id: "evt_dp2", type: "charge.dispute.created", data: { object: { id: "dp_2", payment_intent: "pi_dee1" } } }, NOW + 86_400_000);
    expect(dp.body.applied).toBe(true);
    expect((await statsOf(kv, ana.uid)).rewards.at(-1)!.reason).toContain("not clawed back");
  });

  it("account deletion removes the code and referral records", async () => {
    const { kv, env, s, ana, code } = await setup();
    expect(kv.store.get(`ref:code:${code}`)).toBeTruthy();
    const del = await call(env, s, "/auth/delete", { token: ana.token, body: { password: "correct horse battery" } });
    expect([200, 204]).toContain(del.status);
    expect(kv.store.get(`ref:code:${code}`)).toBeUndefined();
    expect(kv.store.get(`ref:mine:${ana.uid}`)).toBeUndefined();
  });
});
