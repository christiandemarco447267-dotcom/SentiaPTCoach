// Paid plans with Stripe (Checkout + Customer Portal + webhook). No Stripe SDK: the Worker
// calls the REST API with fetch and verifies webhook signatures with Web Crypto.
//
//   POST /billing/checkout  (Bearer) { plan: "base" | "elite", returnBase? } → { url }  (Stripe Checkout page)
//   POST /billing/portal    (Bearer) { returnBase? }                         → { url }  (manage / cancel / change card)
//   POST /billing/webhook   Stripe → us (Stripe-Signature header, STRIPE_WEBHOOK_SECRET)
//   POST /billing/sync      (Bearer) → { ok, changed, plan, account }  re-read this account's subscription from Stripe
//
// Account deletion (accounts.ts) calls stopBillingForDeletion first and deletes nothing unless Stripe
// confirms every subscription is canceled. Webhook events that should change access but match no
// account / price are kept under billing:unmatched:<eventId> (30 days) and raised as an owner alert.
//
// Without STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET + both price ids every /billing/* route answers
// 503 and the app shows "Paid plans launching soon". There is no bypass: the only thing that ever
// writes a paid plan onto an account is a webhook event whose signature checks out.
//
// KV keys:
//   acct:user:<uid>            user record; `billing` holds the plan (see plans.ts)
//   billing:cust:<customerId>  → uid   (to find the account for subscription events)
//   billing:evt:<eventId>      → "1"   (3-day TTL; Stripe retries, so each event is applied once)
//   billing:renewal-sent:<subscriptionId>:<renewalUnix> → "1"  (45-day TTL; one renewal reminder per period)
//
// Referrals (referrals.ts): Checkout adds the friend coupon for an invited new Elite subscriber, and the
// webhook's invoice.paid / charge.refunded / charge.dispute.created events grant or take back the
// referrer's $5. Those three event types must be enabled on the Stripe webhook endpoint.

import { authenticate, getUser, publicAccount, putUser, type UserRecord } from "./auth";
import type { Env } from "./env";
import { errorJson, json, readJson } from "./http";
import { MemoryRateLimiter } from "./ratelimit";
import { effectivePlan, higherPlan, mergeCompBilling, PAID_STATUSES, type BillingRecord, type PlanId } from "./plans";
import { reportServerIssue } from "./ops";
import { sendRenewalReminder } from "./renewal";
import { friendDiscountFor, handleReferralEvent, type StripeCall } from "./referrals";
import { trimTrailingSlashes } from "./text";

const STRIPE_API = "https://api.stripe.com/v1";

/**
 * Auto-renewal disclosure shown next to Stripe Checkout's pay button (custom_text.submit), so the
 * renewal terms are clear and close to the consent (California and other state auto-renewal laws).
 * Keep it in step with Terms §9 and /subscriptions. Stripe allows up to 1,200 characters.
 */
export const RENEWAL_DISCLOSURE =
  "Your Sentia plan renews automatically every month at the price shown, plus any applicable tax, and is charged to this payment method until you cancel. " +
  "Cancel anytime online in Sentia: Settings > Plan & billing > Manage billing. Cancelling stops future charges; your plan stays active until the end of the period you paid for. " +
  "By subscribing you agree to the Terms of Service and the Subscription, Billing & Refund Policy at sentiacoach.com/subscriptions. Play money only: Sentia is not investment advice.";
/**
 * Stripe API version for every call. Must be 2025-03-31.basil or newer: accounts with Managed
 * Payments on (the default for new Stripe accounts) reject Checkout on older versions. Basil moved
 * current_period_end onto subscription items, which applyStripeEvent already reads.
 */
export const STRIPE_API_VERSION = "2025-03-31.basil";
/** Stripe's default: reject signatures older than 5 minutes (replay protection). */
export const WEBHOOK_TOLERANCE_S = 300;
export const LAUNCHING_SOON = "Paid plans are launching soon. Nothing has been charged.";

const billingBurst = new MemoryRateLimiter(10, 60_000);
export function resetBillingLimiter() {
  (billingBurst as unknown as { hits: Map<string, unknown> }).hits.clear();
}

export function stripeConfigured(env: Env): boolean {
  return Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_BASE && env.STRIPE_PRICE_ELITE);
}

/** Stripe price id → plan (null for a price we don't sell). */
export function planForPrice(env: Env, priceId: unknown): Exclude<PlanId, "free"> | null {
  if (typeof priceId !== "string" || !priceId) return null;
  if (priceId === env.STRIPE_PRICE_ELITE) return "elite";
  if (priceId === env.STRIPE_PRICE_BASE) return "base";
  return null;
}

export function priceForPlan(env: Env, plan: unknown): string | null {
  if (plan === "base") return env.STRIPE_PRICE_BASE ?? null;
  if (plan === "elite") return env.STRIPE_PRICE_ELITE ?? null;
  return null;
}

// ---- webhook signature (Stripe-Signature: t=<unix>,v1=<hex hmac>[,v1=…]) ----------------

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

/** Build a Stripe-Signature header (used by the tests; mirrors what Stripe sends). */
export async function signPayload(secret: string, payload: string, timestamp: number): Promise<string> {
  return `t=${timestamp},v1=${await hmacSha256Hex(secret, `${timestamp}.${payload}`)}`;
}

export async function verifyStripeSignature(payload: string, header: string | null, secret: string, nowMs: number, toleranceS = WEBHOOK_TOLERANCE_S): Promise<boolean> {
  if (!header || !secret) return false;
  let t = NaN;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") t = Number.parseInt(v, 10);
    else if (k === "v1" && /^[0-9a-f]{64}$/.test(v)) sigs.push(v);
  }
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(nowMs / 1000 - t) > toleranceS) return false;
  const expected = await hmacSha256Hex(secret, `${t}.${payload}`);
  let ok = false;
  for (const s of sigs) if (timingSafeEqualHex(s, expected)) ok = true;
  return ok;
}

// ---- Stripe REST ------------------------------------------------------------------------

/** application/x-www-form-urlencoded with Stripe's bracket notation for nested fields. */
export function formEncode(data: Record<string, unknown>, prefix = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") {
      const nested = formEncode(Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [String(i), x])) : (v as Record<string, unknown>), key);
      if (nested) parts.push(nested);
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return parts.join("&");
}

async function stripe(env: Env, f: typeof fetch, method: "POST" | "GET" | "DELETE", path: string, body?: Record<string, unknown>) {
  const res = await f(`${STRIPE_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded", "Stripe-Version": STRIPE_API_VERSION },
    ...(body ? { body: formEncode(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // keep empty
  }
  if (!res.ok) {
    // Visible in `wrangler tail` / Workers logs. Stripe error messages never contain the secret key.
    const err = (data.error ?? {}) as { type?: unknown; code?: unknown; message?: unknown };
    console.error(`stripe ${method} ${path} -> ${res.status}`, String(err.type ?? ""), String(err.code ?? ""), String(err.message ?? "").slice(0, 300));
  }
  return { ok: res.ok, status: res.status, data };
}

/** Where Stripe sends the person back to. Only our own sites (never an address from the request body). */
function returnBase(raw: unknown, env: Env, origin: string | null): string {
  const allowed = ["https://sentiacoach.com", "https://www.sentiacoach.com", "https://christiandemarco447267-dotcom.github.io/SentiaPTCoach"];
  const fromEnv = trimTrailingSlashes((env.SITE_URL ?? "").trim());
  if (fromEnv) allowed.push(fromEnv);
  const candidate = typeof raw === "string" ? trimTrailingSlashes(raw.trim()) : "";
  if (candidate && (allowed.includes(candidate) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(candidate))) return candidate;
  if (origin && allowed.includes(origin)) return origin;
  return fromEnv || "https://sentiacoach.com";
}

/** The Stripe REST helper bound to this env + fetch (used by referrals.ts). */
export function stripeCaller(env: Env, f: typeof fetch): StripeCall {
  return (method, path, body) => stripe(env, f, method, path, body);
}

// ---- applying webhook events --------------------------------------------------------------

const custKey = (id: string) => `billing:cust:${id}`;
const evtKey = (id: string) => `billing:evt:${id}`;

async function userForEvent(kv: KVNamespace, uid: unknown, customerId: unknown): Promise<UserRecord | null> {
  if (typeof uid === "string" && uid) {
    const u = await getUser(kv, uid);
    if (u) return u;
  }
  if (typeof customerId === "string" && customerId) {
    const mapped = await kv.get(custKey(customerId));
    if (mapped) return getUser(kv, mapped);
  }
  return null;
}

async function saveBilling(kv: KVNamespace, user: UserRecord, incoming: BillingRecord): Promise<boolean> {
  // Stripe doesn't promise event order: never let an older event overwrite a newer one.
  if (user.billing && user.billing.updatedAt > incoming.updatedAt) return false;
  // Complimentary access (plans.ts mergeCompBilling): Stripe can raise it or update the ids, never take it away.
  const next = mergeCompBilling(user.billing, incoming);
  if (next === user.billing) return false;
  user.billing = next;
  await putUser(kv, user);
  if (next.customerId) await kv.put(custKey(next.customerId), user.id);
  return true;
}

type StripeEvent = { id?: string; type?: string; created?: number; data?: { object?: Record<string, unknown> } };

export type ApplyResult = { applied: boolean; uid?: string; plan?: PlanId; reason?: string };

/** Apply one verified Stripe event to the account it belongs to. */
export async function applyStripeEvent(env: Env, kv: KVNamespace, event: StripeEvent, f: typeof fetch = fetch): Promise<ApplyResult> {
  const obj = event.data?.object ?? {};
  const at = (event.created ?? 0) * 1000;
  const metadata = (obj.metadata ?? {}) as Record<string, unknown>;

  if (event.type === "checkout.session.completed") {
    if (obj.mode !== "subscription") return { applied: false, reason: "not-subscription" };
    const user = await userForEvent(kv, obj.client_reference_id ?? metadata.uid, obj.customer);
    if (!user) return { applied: false, reason: "no-account" };
    const plan = metadata.plan === "elite" || metadata.plan === "base" ? metadata.plan : null;
    if (!plan) return { applied: false, reason: "unknown-plan" };
    const paid = obj.payment_status === "paid" || obj.payment_status === "no_payment_required";
    const prev = user.billing;
    const next: BillingRecord = {
      plan,
      status: paid ? "active" : "incomplete",
      customerId: typeof obj.customer === "string" ? obj.customer : prev?.customerId,
      subscriptionId: typeof obj.subscription === "string" ? obj.subscription : prev?.subscriptionId,
      updatedAt: at,
    };
    const applied = await saveBilling(kv, user, next);
    return { applied, uid: user.id, plan: effectivePlan(user.billing, at) };
  }

  if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const user = await userForEvent(kv, metadata.uid, obj.customer);
    if (!user) return { applied: false, reason: "no-account" };
    const items = ((obj.items as { data?: { price?: { id?: string }; current_period_end?: number }[] } | undefined)?.data ?? []);
    const plan = items.map((i) => planForPrice(env, i.price?.id)).find(Boolean) ?? null;
    const deleted = event.type === "customer.subscription.deleted";
    if (!plan && !deleted) return { applied: false, reason: "unknown-price" };
    const periodEnd = (obj.current_period_end as number | undefined) ?? items[0]?.current_period_end;
    const next: BillingRecord = {
      plan: plan ?? user.billing?.plan ?? "base",
      status: deleted ? "canceled" : String(obj.status ?? "incomplete"),
      customerId: typeof obj.customer === "string" ? obj.customer : user.billing?.customerId,
      subscriptionId: typeof obj.id === "string" ? obj.id : user.billing?.subscriptionId,
      ...(typeof periodEnd === "number" ? { currentPeriodEnd: periodEnd * 1000 } : {}),
      ...(obj.cancel_at_period_end === true ? { cancelAtPeriodEnd: true } : {}),
      updatedAt: at,
    };
    const applied = await saveBilling(kv, user, next);
    return { applied, uid: user.id, plan: effectivePlan(user.billing, at) };
  }

  if (event.type === "invoice.paid" || event.type === "charge.refunded" || event.type === "charge.dispute.created") {
    const r = await handleReferralEvent(env, kv, event, stripeCaller(env, f), async (customerId) => (customerId ? kv.get(custKey(customerId)) : null), at || Date.now());
    return { applied: r.handled, reason: r.reason };
  }

  if (event.type === "invoice.upcoming") {
    // Renewal reminder email a few days before a Base / Elite plan renews (renewal.ts).
    const r = await sendRenewalReminder(env, kv, obj, (price) => planForPrice(env, price), f);
    return { applied: r.sent, reason: r.sent ? "renewal-reminder-sent" : r.reason };
  }

  return { applied: false, reason: "ignored-type" };
}

// ---- account deletion: stop billing first (F44) --------------------------------------------

/** Subscription statuses that can still charge (or come back to charging) the customer. */
const BILLABLE = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);
const goneCustKey = (id: string) => `billing:gone:${id}`;

export type StopBillingResult = { ok: true; canceled: string[] } | { ok: false; reason: "billing-unavailable" | "stripe-error"; detail?: string };

/**
 * Before an account is deleted: cancel every subscription its Stripe customer still has, and confirm
 * with Stripe that each one is now canceled. Only `ok: true` lets the deletion go ahead; anything
 * else leaves the account (and its billing link) untouched so the person can retry or cancel in
 * Manage billing. Nothing is removed from KV here.
 */
export async function stopBillingForDeletion(env: Env, user: UserRecord, f: typeof fetch = fetch): Promise<StopBillingResult> {
  const b = user.billing;
  if (!b?.customerId && !b?.subscriptionId) return { ok: true, canceled: [] };
  if (!env.STRIPE_SECRET_KEY) {
    // No way to talk to Stripe: only safe when the record already says nothing can bill.
    return b.status === "canceled" || b.status === "incomplete_expired" ? { ok: true, canceled: [] } : { ok: false, reason: "billing-unavailable" };
  }
  try {
    const ids = new Set<string>();
    if (b.customerId) {
      const list = await stripe(env, f, "GET", `/subscriptions?customer=${encodeURIComponent(b.customerId)}&status=all&limit=100`);
      if (!list.ok && list.status !== 404) return { ok: false, reason: "stripe-error", detail: `list ${list.status}` };
      for (const s of (list.data.data as { id?: unknown; status?: unknown }[] | undefined) ?? []) {
        if (typeof s.id === "string" && BILLABLE.has(String(s.status))) ids.add(s.id);
      }
    }
    if (b.subscriptionId && b.status !== "canceled" && !b.customerId) ids.add(b.subscriptionId);
    const canceled: string[] = [];
    for (const id of ids) {
      const res = await stripe(env, f, "DELETE", `/subscriptions/${encodeURIComponent(id)}`);
      const code = String(((res.data.error ?? {}) as { code?: unknown }).code ?? "");
      if (res.ok && res.data.status === "canceled") canceled.push(id);
      else if (res.status === 404 && code === "resource_missing") continue; // already gone
      else return { ok: false, reason: "stripe-error", detail: `cancel ${res.status}` };
    }
    return { ok: true, canceled };
  } catch {
    return { ok: false, reason: "stripe-error", detail: "network" };
  }
}

/** After a confirmed cancellation: drop the customer → account link, and remember the customer was deleted. */
export async function forgetBillingForDeletedAccount(kv: KVNamespace, user: UserRecord): Promise<void> {
  const id = user.billing?.customerId;
  if (!id) return;
  await kv.delete(custKey(id));
  // Late Stripe events for this customer (the cancellation itself) are expected, not "unmatched".
  await kv.put(goneCustKey(id), "1", { expirationTtl: 30 * 86_400 });
}

// ---- reconciliation: payment vs access (F20) ---------------------------------------------------

const unmatchedKey = (id: string) => `billing:unmatched:${id}`;

/** A paid-plan event that couldn't change any account is kept for the owner and raised as an alert. */
async function recordUnmatched(env: Env, kv: KVNamespace, event: StripeEvent, reason: string, now: number, f: typeof fetch): Promise<void> {
  const obj = event.data?.object ?? {};
  const customer = typeof obj.customer === "string" ? obj.customer : undefined;
  if (customer && (await kv.get(goneCustKey(customer)))) return; // a deleted account's own cancellation
  const id = event.id ?? `noid-${now}`;
  await kv.put(unmatchedKey(id), JSON.stringify({ id, type: event.type, reason, customer, at: new Date(now).toISOString() }), { expirationTtl: 30 * 86_400 });
  await reportServerIssue(env, "billing", `Stripe ${event.type} not applied (${reason})`, `event ${id}${customer ? ` customer ${customer}` : ""}`, now, f);
}

/** Events that should change an account's access; when one can't, it's an unmatched payment. */
const ACCESS_EVENTS = new Set(["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]);
const UNMATCHED_REASONS = new Set(["no-account", "unknown-plan", "unknown-price"]);

type StripeSub = { id?: string; status?: string; customer?: string; created?: number; metadata?: Record<string, unknown>; items?: unknown; current_period_end?: number; cancel_at_period_end?: boolean };

/**
 * On-demand check: read this account's subscriptions straight from Stripe and apply the newest one,
 * so a missed or out-of-order webhook can't leave a paying customer on Free (or the reverse).
 * Only subscriptions on the account's own customer, or tagged with its uid by our Checkout, count.
 */
export async function syncBillingFromStripe(env: Env, kv: KVNamespace, user: UserRecord, now: number, f: typeof fetch = fetch): Promise<{ ok: boolean; changed: boolean; plan: PlanId }> {
  const subs: StripeSub[] = [];
  const customer = user.billing?.customerId;
  if (customer) {
    const r = await stripe(env, f, "GET", `/subscriptions?customer=${encodeURIComponent(customer)}&status=all&limit=20`);
    if (!r.ok) return { ok: false, changed: false, plan: effectivePlan(user.billing, now) };
    subs.push(...(((r.data.data as StripeSub[] | undefined) ?? []) as StripeSub[]));
  } else {
    const q = encodeURIComponent(`metadata['uid']:'${user.id.replace(/[^A-Za-z0-9_-]/g, "")}'`);
    const r = await stripe(env, f, "GET", `/subscriptions/search?query=${q}&limit=20`);
    if (!r.ok) return { ok: false, changed: false, plan: effectivePlan(user.billing, now) };
    subs.push(...(((r.data.data as StripeSub[] | undefined) ?? []) as StripeSub[]).filter((s) => s.metadata?.uid === user.id));
  }
  const known = subs.filter((s) => (((s.items as { data?: { price?: { id?: string } }[] } | undefined)?.data) ?? []).some((i) => planForPrice(env, i.price?.id)));
  const rank = (s: StripeSub) => (PAID_STATUSES.has(String(s.status)) ? 2 : s.status === "canceled" ? 0 : 1);
  known.sort((a, b) => rank(b) - rank(a) || (b.created ?? 0) - (a.created ?? 0));
  const best = known[0];
  if (!best) return { ok: true, changed: false, plan: effectivePlan(user.billing, now) };
  const before = JSON.stringify(user.billing ?? null);
  const type = best.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated";
  await applyStripeEvent(env, kv, { type, created: Math.floor(now / 1000), data: { object: { ...best, metadata: { ...(best.metadata ?? {}), uid: user.id } } as Record<string, unknown> } }, f);
  const fresh = (await getUser(kv, user.id)) ?? user;
  return { ok: true, changed: JSON.stringify(fresh.billing ?? null) !== before, plan: effectivePlan(fresh.billing, now) };
}

// ---- routes --------------------------------------------------------------------------------

export const DISCOUNT_UNAVAILABLE =
  "We couldn't apply your $5 friend discount right now, so checkout didn't open and nothing was charged. Try again in a few minutes, or continue at the regular price.";
const discountUnavailable = (headers: Record<string, string>) => json({ error: DISCOUNT_UNAVAILABLE, discountUnavailable: true }, 409, headers);

type RouteArgs = { request: Request; env: Env; path: string; cors: Record<string, string>; ip: string; now: number; f?: typeof fetch };

/** Handles /billing/*; returns null for any other path. */
export async function handleBillingRoute(args: RouteArgs): Promise<Response | null> {
  const { request, env, path, cors, ip, now } = args;
  const f = args.f ?? fetch;
  if (!path.startsWith("/billing/")) return null;
  const noStore = { ...cors, "Cache-Control": "no-store" };
  if (!stripeConfigured(env) || !env.SENTIA_KV) return json({ error: LAUNCHING_SOON, launchingSoon: true }, 503, noStore);
  const kv = env.SENTIA_KV;

  if (path === "/billing/webhook" && request.method === "POST") {
    const payload = await request.text();
    if (payload.length > 256_000) return errorJson(413, "Too large.", cors);
    const ok = await verifyStripeSignature(payload, request.headers.get("Stripe-Signature"), env.STRIPE_WEBHOOK_SECRET as string, now);
    if (!ok) return errorJson(400, "Invalid signature.", cors);
    let event: StripeEvent;
    try {
      event = JSON.parse(payload) as StripeEvent;
    } catch {
      return errorJson(400, "Invalid payload.", cors);
    }
    if (event.id && (await kv.get(evtKey(event.id)))) return json({ received: true, duplicate: true }, 200, cors);
    const result = await applyStripeEvent(env, kv, event, f);
    if (ACCESS_EVENTS.has(String(event.type)) && !result.applied && UNMATCHED_REASONS.has(String(result.reason))) {
      await recordUnmatched(env, kv, event, String(result.reason), now, f).catch(() => undefined);
    }
    // A renewal email Resend didn't accept: answer 500 (event not marked) so Stripe retries it later.
    if (event.type === "invoice.upcoming" && result.reason === "send-failed") return errorJson(500, "Email not sent yet.", cors);
    // A referral reward Stripe wouldn't take back yet: answer 500 so Stripe retries the event.
    if (result.reason === "stripe-error") return errorJson(500, "Try again later.", cors);
    if (event.id) await kv.put(evtKey(event.id), "1", { expirationTtl: 3 * 86_400 });
    return json({ received: true, applied: result.applied }, 200, cors);
  }

  if (path === "/billing/sync" && request.method === "POST") {
    // On-demand check (back from Checkout, or a plan that looks out of date): Stripe is the source of truth.
    if (!billingBurst.check(ip, now).ok) return errorJson(429, "Too many requests. Please wait a minute.", cors);
    const auth = await authenticate(request, env, now);
    if (!auth) return errorJson(401, "Sign in to check your plan.", cors);
    const r = await syncBillingFromStripe(env, kv, auth.user, now, f);
    if (!r.ok) return errorJson(502, "Couldn't check your plan with Stripe right now. Please try again.", cors);
    const fresh = (await getUser(kv, auth.user.id)) ?? auth.user;
    return json({ ok: true, changed: r.changed, plan: r.plan, account: publicAccount(fresh) }, 200, noStore);
  }

  if ((path === "/billing/checkout" || path === "/billing/portal") && request.method === "POST") {
    if (!billingBurst.check(ip, now).ok) return errorJson(429, "Too many requests. Please wait a minute.", cors);
    const auth = await authenticate(request, env, now);
    if (!auth) return errorJson(401, "Sign in with a confirmed email to manage a plan.", cors);
    const { user } = auth;
    const body = (await readJson(request, 2000)) as Record<string, unknown> | null;
    const base = returnBase(body?.returnBase, env, request.headers.get("Origin"));

    if (path === "/billing/portal") {
      const customer = user.billing?.customerId;
      if (!customer) return errorJson(400, "There's no billing account yet. Pick a plan first.", cors);
      const res = await stripe(env, f, "POST", "/billing_portal/sessions", { customer, return_url: `${base}/app/settings/?billing=returned#plan` });
      if (!res.ok || typeof res.data.url !== "string") return errorJson(502, "Couldn't open billing right now. Please try again.", cors);
      return json({ url: res.data.url }, 200, noStore);
    }

    const plan = body?.plan;
    const price = priceForPlan(env, plan);
    if (!price) return errorJson(400, "Pick Base or Elite.", cors);
    const current = effectivePlan(user.billing, now);
    if (user.billing?.comp && current !== "free" && higherPlan(current, plan as PlanId) === current) {
      // Complimentary access already covers this plan: nothing to buy.
      const compPlan = user.billing.compPlan ?? user.billing.plan;
      return json({ error: `You have complimentary ${compPlan === "elite" ? "Elite" : "Base"}. There's nothing to pay for.`, comp: true }, 409, noStore);
    }
    if (current !== "free" && user.billing?.customerId && !user.billing?.comp) {
      // Already paying: plan changes and cancellations happen in the billing portal (prorated by Stripe).
      return json({ error: "You already have a plan. Change it in Manage billing.", usePortal: true }, 409, noStore);
    }
    const realEmail = user.email.endsWith(".invalid") ? undefined : user.email;
    // Invited friend on their first Elite checkout: $5 off the first month (a coupon can't be combined
    // with the promotion-code box, so that box is hidden for these checkouts). The discount we advertise
    // is never dropped silently (F52): if it can't be checked or Stripe refuses it, no checkout opens and
    // the person chooses to wait or to continue at the regular price (skipDiscount).
    const friend = body?.skipDiscount === true ? { kind: "none" as const } : await friendDiscountFor(kv, user, plan, body?.ref, stripeCaller(env, f), now);
    if (friend.kind === "unavailable") return discountUnavailable(noStore);
    const discount = friend.kind === "discount" ? friend : null;
    const meta = { uid: user.id, plan, ...(discount ? { ref: discount.referrerUid, ref_code: discount.code } : {}) };
    const sessionBody: Record<string, unknown> = {
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      client_reference_id: user.id,
      ...(user.billing?.customerId ? { customer: user.billing.customerId } : realEmail ? { customer_email: realEmail } : {}),
      metadata: meta,
      subscription_data: { metadata: meta },
      ...(discount ? { discounts: [{ coupon: discount.coupon }] } : { allow_promotion_codes: "true" }),
      custom_text: { submit: { message: RENEWAL_DISCLOSURE } },
      success_url: `${base}/app/settings/?billing=success#plan`,
      cancel_url: `${base}/pricing/?billing=cancelled`,
    };
    let res = await stripe(env, f, "POST", "/checkout/sessions", sessionBody);
    if (!res.ok && /managed payments/i.test(String((res.data.error as { message?: unknown } | undefined)?.message ?? ""))) {
      // Stripe Managed Payments (merchant of record) rejects custom_text and shows its own renewal terms.
      // The same disclosure is on our pricing page next to the button. The discount stays on.
      const rest = { ...sessionBody };
      delete rest.custom_text;
      res = await stripe(env, f, "POST", "/checkout/sessions", rest);
    }
    if (!res.ok && discount) {
      await reportServerIssue(env, "billing", "Referral coupon refused at checkout", `Stripe ${res.status} for ${discount.coupon}`, now, f).catch(() => undefined);
      return discountUnavailable(noStore);
    }
    if (!res.ok || typeof res.data.url !== "string") return errorJson(502, "Couldn't start checkout right now. Please try again.", cors);
    return json({ url: res.data.url }, 200, noStore);
  }

  return errorJson(404, "Not found.", cors);
}
