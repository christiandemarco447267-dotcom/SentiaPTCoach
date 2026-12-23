// Two-sided referral program (approved Dec 21, 2026).
//
//   GET  /referrals/me     (Bearer) → { code, url, invited, rewards…, referredBy }  (creates the code on first use)
//   POST /referrals/claim  (Bearer) { code } → { ok, discount }                    (a friend attaches a code)
//
// How it works:
// - Every signed-in account gets a personal code and link (https://sentiacoach.com/invite/?c=CODE).
// - A friend who claims it (on sign-up, or it rides along with their first Elite checkout) gets the
//   Stripe coupon FRIEND_COUPON ($5 off the first Elite month: $14.99 → $9.99) on Checkout.
// - When that friend's first Elite invoice is paid (webhook invoice.paid), the referrer earns REWARD_COUPON
//   ($5 off their next bill), added as a once-off discount on their subscription. Without a paid
//   subscription the reward is banked and added when they subscribe. A subscription can hold one reward
//   coupon at a time, so further rewards wait and are added after each bill (one $5 per bill).
// - Mechanism: coupons, not customer-balance credits. Stripe Managed Payments (merchant of record) supports
//   coupons on Checkout and on subscriptions (verified in test mode Dec 21, 2026); a coupon discounts before
//   tax, while a balance credit would apply after tax and isn't documented for Managed Payments.
// - Anti-abuse: no self-referral (same account, same email after removing +tags / Gmail dots, same Stripe
//   customer, same card fingerprint when Stripe shares one); the friend must be new (no Stripe customer on
//   their account and no subscription under their email); one reward per friend; at most REWARD_CAP_PER_YEAR
//   rewards per referrer in any 365 days; a refund or chargeback of the friend's payment within
//   REVERSAL_WINDOW_MS takes the reward back (if it hasn't been used on a bill yet).
//
// KV keys (all small, written only when something happens; well inside the free plan's 1,000 writes/day):
//   ref:mine:<uid>        → CODE                                   (written once)
//   ref:code:<CODE>       → { uid, email: canonical-email hash }     (written once)
//   ref:by:<friendUid>    → { code, referrerUid, at }              (written once, on claim)
//   ref:stats:<uid>       → ReferralStats for the referrer          (written per claim / reward / change)
//   ref:done:<friendUid>  → referrerUid                            (one reward per friend, ever)
//   ref:pi:<paymentIntent>→ { friendUid, referrerUid }   (60-day TTL; finds the reward again on a refund/dispute)

import { authenticate, getUser, type UserRecord } from "./auth";
import type { Env } from "./env";
import { errorJson, json, readJson } from "./http";
import { effectivePlan } from "./plans";
import { MemoryRateLimiter } from "./ratelimit";
import { trimTrailingSlashes } from "./text";

export const FRIEND_COUPON = "SENTIA_REF_FRIEND_5";
export const REWARD_COUPON = "SENTIA_REF_REWARD_5";
export const FRIEND_DISCOUNT_CENTS = 500;
export const REWARD_CENTS = 500;
export const REWARD_CAP_PER_YEAR = 12;
export const REVERSAL_WINDOW_MS = 14 * 86_400_000;
const YEAR_MS = 365 * 86_400_000;
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
const CODE_LEN = 7;
const STATS_MAX = 60;

export type StripeCall = (method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; data: Record<string, unknown> }>;

export type RewardStatus = "pending" | "applied" | "used" | "reversed" | "capped" | "blocked";
export type Reward = {
  /** The friend's first paid Elite invoice (in_…). */
  id: string;
  friend: string;
  at: number;
  status: RewardStatus;
  reason?: string;
  pi?: string;
  subscriptionId?: string;
  discountId?: string;
  updatedAt: number;
};
export type ReferralStats = { v: 1; invited: number; rewards: Reward[] };

const mineKey = (uid: string) => `ref:mine:${uid}`;
const codeKey = (code: string) => `ref:code:${code}`;
const byKey = (uid: string) => `ref:by:${uid}`;
const statsKey = (uid: string) => `ref:stats:${uid}`;
const doneKey = (uid: string) => `ref:done:${uid}`;
const piKey = (pi: string) => `ref:pi:${pi}`;

const claimBurst = new MemoryRateLimiter(30, 60_000);
export function resetReferralLimiter() {
  (claimBurst as unknown as { hits: Map<string, unknown> }).hits.clear();
}

// ---- helpers ----------------------------------------------------------------------------

export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== CODE_LEN) return null;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return null;
  return code;
}

export function newCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  // Rejection sampling: a byte is used only below the largest multiple of the alphabet size (248 for 31
  // letters), so every letter is equally likely. A plain `% 31` would favour the first 8 letters.
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  for (let round = 0; out.length < CODE_LEN; round += 1) {
    if (round > 64) throw new Error("random source returned no usable bytes");
    for (const b of random(CODE_LEN * 2)) {
      if (b < limit) out += CODE_ALPHABET[b % n];
      if (out.length === CODE_LEN) break;
    }
  }
  return out;
}

/** The same mailbox written differently: lower case, no "+tag", and Gmail ignores dots. */
export function canonicalEmail(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

async function emailHash(email: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`sentia-ref:${canonicalEmail(email)}`));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function readJsonKey<T>(kv: KVNamespace, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function readStats(kv: KVNamespace, uid: string): Promise<ReferralStats> {
  const s = await readJsonKey<ReferralStats>(kv, statsKey(uid));
  return s && Array.isArray(s.rewards) ? s : { v: 1, invited: 0, rewards: [] };
}

async function writeStats(kv: KVNamespace, uid: string, stats: ReferralStats): Promise<void> {
  // Keep the newest records; older finished ones only matter for the yearly cap, which is 12.
  if (stats.rewards.length > STATS_MAX) stats.rewards = stats.rewards.slice(-STATS_MAX);
  await kv.put(statsKey(uid), JSON.stringify(stats));
}

export function siteBase(env: Env): string {
  return (trimTrailingSlashes((env.SITE_URL ?? "").trim()) || "https://sentiacoach.com");
}

export function inviteUrl(env: Env, code: string): string {
  return `${siteBase(env)}/invite/?c=${code}`;
}

/** Rewards that count toward the yearly cap: earned and not taken back. */
function countsTowardCap(r: Reward, now: number): boolean {
  return (r.status === "pending" || r.status === "applied" || r.status === "used") && now - r.at < YEAR_MS;
}

export function summarize(stats: ReferralStats, now: number) {
  const n = (s: RewardStatus) => stats.rewards.filter((r) => r.status === s).length;
  const earnedThisYear = stats.rewards.filter((r) => countsTowardCap(r, now)).length;
  return {
    invited: stats.invited,
    earned: n("pending") + n("applied") + n("used"),
    waiting: n("pending"),
    onNextBill: n("applied"),
    used: n("used"),
    reversed: n("reversed"),
    cap: REWARD_CAP_PER_YEAR,
    remainingThisYear: Math.max(0, REWARD_CAP_PER_YEAR - earnedThisYear),
  };
}

// ---- codes -------------------------------------------------------------------------------

export async function ensureCode(kv: KVNamespace, user: UserRecord): Promise<string> {
  const existing = await kv.get(mineKey(user.id));
  if (existing && normalizeCode(existing)) return existing;
  for (let i = 0; i < 6; i += 1) {
    const code = newCode();
    if (await kv.get(codeKey(code))) continue;
    await kv.put(codeKey(code), JSON.stringify({ uid: user.id, email: await emailHash(user.email) }));
    await kv.put(mineKey(user.id), code);
    return code;
  }
  throw new Error("Could not create a referral code.");
}

export type ClaimResult = { ok: true; code: string; referrerUid: string; already?: boolean } | { ok: false; status: number; reason: string; error: string };

/** Attach a friend's code to this account (once). */
export async function claimCode(kv: KVNamespace, user: UserRecord, rawCode: unknown, now: number): Promise<ClaimResult> {
  const code = normalizeCode(rawCode);
  if (!code) return { ok: false, status: 400, reason: "invalid", error: "That invite code isn't valid." };
  const existing = await readJsonKey<{ code: string; referrerUid: string }>(kv, byKey(user.id));
  if (existing) {
    if (existing.code === code) return { ok: true, code, referrerUid: existing.referrerUid, already: true };
    return { ok: false, status: 409, reason: "already-referred", error: "This account already used a friend's invite." };
  }
  const owner = await readJsonKey<{ uid: string; email: string }>(kv, codeKey(code));
  if (!owner?.uid) return { ok: false, status: 404, reason: "invalid", error: "That invite code isn't valid." };
  if (owner.uid === user.id || owner.email === (await emailHash(user.email))) {
    return { ok: false, status: 400, reason: "self", error: "You can't use your own invite." };
  }
  if (user.billing?.customerId) {
    return { ok: false, status: 409, reason: "not-new", error: "Invites are for new subscribers. This account has subscribed before." };
  }
  const referrer = await getUser(kv, owner.uid);
  if (!referrer) return { ok: false, status: 404, reason: "invalid", error: "That invite code isn't valid." };
  if (referrer.billing?.customerId && referrer.billing.customerId === user.billing?.customerId) {
    return { ok: false, status: 400, reason: "self", error: "You can't use your own invite." };
  }
  await kv.put(byKey(user.id), JSON.stringify({ code, referrerUid: owner.uid, at: now }));
  const stats = await readStats(kv, owner.uid);
  stats.invited += 1;
  await writeStats(kv, owner.uid, stats);
  return { ok: true, code, referrerUid: owner.uid };
}

// ---- checkout: does this friend get the $5? ----------------------------------------------

export type FriendDiscount = { kind: "discount"; coupon: string; referrerUid: string; code: string } | { kind: "none" } | { kind: "unavailable" };

/**
 * The friend discount for an Elite checkout. Claims `rawCode` first when the account has none yet
 * (a code saved on the device rides along with the checkout). "none" = not eligible (no invite, Base,
 * already a customer, already rewarded); "unavailable" = eligible as far as we know, but Stripe couldn't
 * confirm it just now, so checkout must not open without it (F52). Never throws.
 */
export async function friendDiscountFor(kv: KVNamespace, user: UserRecord, plan: unknown, rawCode: unknown, stripe: StripeCall, now: number): Promise<FriendDiscount> {
  const none = { kind: "none" } as const;
  let invited = false;
  try {
    if (user.billing?.customerId) return none; // already a customer
    let by = await readJsonKey<{ code: string; referrerUid: string }>(kv, byKey(user.id));
    if (!by && rawCode) {
      const claimed = await claimCode(kv, user, rawCode, now);
      if (claimed.ok) by = { code: claimed.code, referrerUid: claimed.referrerUid };
    }
    if (!by || plan !== "elite") return none;
    if (await kv.get(doneKey(user.id))) return none;
    if (user.email.endsWith(".invalid")) return none;
    invited = true;
    // New customer: no Stripe customer under this email with any subscription (active or not).
    const found = await stripe("GET", `/customers?email=${encodeURIComponent(user.email)}&limit=5`);
    if (!found.ok) return { kind: "unavailable" };
    const customers = ((found.data.data as { id?: string }[] | undefined) ?? []).map((c) => c.id).filter((id): id is string => typeof id === "string");
    for (const id of customers) {
      const subs = await stripe("GET", `/subscriptions?customer=${encodeURIComponent(id)}&status=all&limit=1`);
      if (!subs.ok) return { kind: "unavailable" };
      if (((subs.data.data as unknown[] | undefined) ?? []).length > 0) return none;
    }
    return { kind: "discount", coupon: FRIEND_COUPON, referrerUid: by.referrerUid, code: by.code };
  } catch {
    return invited ? { kind: "unavailable" } : none;
  }
}

// ---- rewards -----------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function discountCouponId(d: unknown): string | undefined {
  if (!d || typeof d !== "object") return undefined;
  const c = (d as Obj).coupon ?? ((d as Obj).source as Obj | undefined)?.coupon;
  return typeof c === "string" ? c : str((c as Obj | undefined)?.id);
}

/** Put one waiting reward on the referrer's subscription (if it has no reward coupon on it already). */
async function applyOne(stats: ReferralStats, subscriptionId: string, stripe: StripeCall, now: number): Promise<boolean> {
  const next = stats.rewards.find((r) => r.status === "pending");
  if (!next) return false;
  const sub = await stripe("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=discounts`);
  if (!sub.ok) return false;
  if (!["active", "trialing"].includes(String(sub.data.status))) return false;
  if (sub.data.cancel_at_period_end === true) return false; // no next bill to discount
  const discounts = (sub.data.discounts as unknown[] | undefined) ?? [];
  if (discounts.some((d) => discountCouponId(d) === REWARD_COUPON)) return false; // one at a time
  const keep = discounts.map((d) => (typeof d === "string" ? d : str((d as Obj).id))).filter((id): id is string => Boolean(id));
  const body: Obj = { discounts: [...keep.map((id) => ({ discount: id })), { coupon: REWARD_COUPON }], proration_behavior: "none", expand: ["discounts"] };
  const res = await stripe("POST", `/subscriptions/${encodeURIComponent(subscriptionId)}`, body);
  if (!res.ok) return false;
  const added = ((res.data.discounts as unknown[] | undefined) ?? []).find((d) => discountCouponId(d) === REWARD_COUPON);
  next.status = "applied";
  next.subscriptionId = subscriptionId;
  next.discountId = typeof added === "string" ? added : str((added as Obj | undefined)?.id);
  next.updatedAt = now;
  return true;
}

async function cardFingerprintOfInvoice(invoiceId: string, stripe: StripeCall): Promise<{ pi?: string; fingerprint?: string }> {
  const pays = await stripe("GET", `/invoice_payments?invoice=${encodeURIComponent(invoiceId)}&limit=3`);
  if (!pays.ok) return {};
  const list = (pays.data.data as Obj[] | undefined) ?? [];
  const paid = list.find((p) => p.status === "paid") ?? list[0];
  const pi = str(((paid?.payment as Obj | undefined) ?? {}).payment_intent);
  if (!pi) return {};
  const intent = await stripe("GET", `/payment_intents/${encodeURIComponent(pi)}?expand[]=latest_charge`);
  const charge = (intent.data.latest_charge ?? {}) as Obj;
  const details = (charge.payment_method_details ?? {}) as Obj;
  return { pi, fingerprint: str(((details.card ?? {}) as Obj).fingerprint) };
}

async function cardFingerprintOfSubscription(subscriptionId: string | undefined, stripe: StripeCall): Promise<string | undefined> {
  if (!subscriptionId) return undefined;
  const sub = await stripe("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}?expand[]=default_payment_method`);
  if (!sub.ok) return undefined;
  const pm = (sub.data.default_payment_method ?? {}) as Obj;
  return str(((pm.card ?? {}) as Obj).fingerprint);
}

export type ReferralEventResult = { handled: boolean; reason: string };

function eliteInvoice(obj: Obj, elitePrice: string | undefined): boolean {
  if (!elitePrice) return false;
  const lines = ((obj.lines as { data?: Obj[] } | undefined)?.data ?? []) as Obj[];
  return lines.some((l) => {
    const p = ((l.pricing as Obj | undefined)?.price_details as Obj | undefined)?.price ?? (l.price as Obj | undefined)?.id;
    return p === elitePrice;
  });
}

/** A friend's first paid Elite invoice → the referrer earns $5 (or a recorded reason why not). */
async function grantForFriend(env: Env, kv: KVNamespace, obj: Obj, friendUid: string, referrerUid: string, stripe: StripeCall, now: number): Promise<ReferralEventResult> {
  const invoiceId = str(obj.id);
  if (!invoiceId) return { handled: false, reason: "no-invoice" };
  if (await kv.get(doneKey(friendUid))) return { handled: false, reason: "already-rewarded" };
  const [friend, referrer] = await Promise.all([getUser(kv, friendUid), getUser(kv, referrerUid)]);
  if (!referrer) return { handled: false, reason: "no-referrer" };
  const stats = await readStats(kv, referrerUid);
  const reward: Reward = { id: invoiceId, friend: friendUid, at: now, status: "pending", updatedAt: now };

  // Anti-abuse checks, cheapest first.
  let blocked: string | undefined;
  if (referrerUid === friendUid) blocked = "self";
  else if (friend && canonicalEmail(friend.email) === canonicalEmail(referrer.email)) blocked = "same-email";
  else if (referrer.billing?.customerId && referrer.billing.customerId === str(obj.customer)) blocked = "same-customer";
  const { pi, fingerprint } = blocked ? {} : await cardFingerprintOfInvoice(invoiceId, stripe).catch(() => ({}) as { pi?: string; fingerprint?: string });
  if (pi) reward.pi = pi;
  if (!blocked && fingerprint) {
    const theirs = await cardFingerprintOfSubscription(referrer.billing?.subscriptionId, stripe).catch(() => undefined);
    if (theirs && theirs === fingerprint) blocked = "same-card";
  }
  if (!blocked && stats.rewards.filter((r) => countsTowardCap(r, now)).length >= REWARD_CAP_PER_YEAR) {
    reward.status = "capped";
    reward.reason = "yearly-cap";
  }
  if (blocked) {
    reward.status = "blocked";
    reward.reason = blocked;
  }

  await kv.put(doneKey(friendUid), referrerUid);
  if (pi && reward.status === "pending") await kv.put(piKey(pi), JSON.stringify({ friendUid, referrerUid }), { expirationTtl: 60 * 86_400 });
  stats.rewards.push(reward);
  if (reward.status === "pending" && effectivePlan(referrer.billing, now) !== "free" && referrer.billing?.subscriptionId) {
    await applyOne(stats, referrer.billing.subscriptionId, stripe, now).catch(() => false);
  }
  await writeStats(kv, referrerUid, stats);
  return { handled: true, reason: reward.status === "blocked" || reward.status === "capped" ? `reward-${reward.status}:${reward.reason}` : `reward-${reward.status}` };
}

/** One of the referrer's own bills was paid: mark a used reward and add the next waiting one. */
async function onReferrerInvoicePaid(kv: KVNamespace, obj: Obj, uid: string, subscriptionId: string | undefined, stripe: StripeCall, now: number): Promise<ReferralEventResult | null> {
  const raw = await kv.get(statsKey(uid));
  if (!raw) return null; // never referred anyone: nothing to do (1 read)
  const stats = await readStats(kv, uid);
  const usedIds = new Set(((obj.total_discount_amounts as { discount?: unknown; amount?: number }[] | undefined) ?? []).filter((d) => (d.amount ?? 0) > 0).map((d) => (typeof d.discount === "string" ? d.discount : str((d.discount as Obj | undefined)?.id))));
  let changed = false;
  for (const r of stats.rewards) {
    if (r.status === "applied" && r.discountId && usedIds.has(r.discountId)) {
      r.status = "used";
      r.updatedAt = now;
      changed = true;
    }
  }
  if (subscriptionId && stats.rewards.some((r) => r.status === "pending")) {
    if (await applyOne(stats, subscriptionId, stripe, now).catch(() => false)) changed = true;
  }
  if (changed) await writeStats(kv, uid, stats);
  return changed ? { handled: true, reason: "referrer-updated" } : null;
}

/** The friend's payment was refunded or disputed within 14 days: take the reward back if it's unused. */
async function reverseForPayment(kv: KVNamespace, pi: string, why: string, stripe: StripeCall, now: number): Promise<ReferralEventResult> {
  const link = await readJsonKey<{ friendUid: string; referrerUid: string }>(kv, piKey(pi));
  if (!link) return { handled: false, reason: "not-a-referral" };
  const stats = await readStats(kv, link.referrerUid);
  const r = stats.rewards.find((x) => x.pi === pi && x.friend === link.friendUid);
  if (!r) return { handled: false, reason: "no-reward" };
  if (now - r.at > REVERSAL_WINDOW_MS) return { handled: false, reason: "outside-window" };
  if (r.status === "reversed" || r.status === "blocked" || r.status === "capped") return { handled: false, reason: `already-${r.status}` };
  let note = why;
  if (r.status === "applied" && r.subscriptionId) {
    const sub = await stripe("GET", `/subscriptions/${encodeURIComponent(r.subscriptionId)}?expand[]=discounts`);
    const discounts = (sub.data.discounts as unknown[] | undefined) ?? [];
    const ids = discounts.map((d) => (typeof d === "string" ? d : str((d as Obj).id))).filter((id): id is string => Boolean(id));
    if (sub.ok && r.discountId && ids.includes(r.discountId)) {
      const keep = ids.filter((id) => id !== r.discountId);
      const res = await stripe("POST", `/subscriptions/${encodeURIComponent(r.subscriptionId)}`, {
        discounts: keep.length ? keep.map((id) => ({ discount: id })) : "",
        proration_behavior: "none",
      });
      if (!res.ok) return { handled: false, reason: "stripe-error" }; // Stripe retries the webhook (500)
    } else {
      note = `${why}; already used on a bill (not clawed back)`;
    }
  } else if (r.status === "used") {
    note = `${why}; already used on a bill (not clawed back)`;
  }
  r.status = "reversed";
  r.reason = note;
  r.updatedAt = now;
  await writeStats(kv, link.referrerUid, stats);
  return { handled: true, reason: "reward-reversed" };
}

/**
 * Referral side of a verified Stripe webhook event (invoice.paid, charge.refunded, charge.dispute.created).
 * `uidForCustomer` finds the Sentia account of a Stripe customer (billing:cust map).
 */
export async function handleReferralEvent(
  env: Env,
  kv: KVNamespace,
  event: { type?: string; data?: { object?: Obj } },
  stripe: StripeCall,
  uidForCustomer: (customerId: string | undefined) => Promise<string | null>,
  now: number,
): Promise<ReferralEventResult> {
  const obj = event.data?.object ?? {};
  if (event.type === "invoice.paid") {
    const details = ((obj.parent as Obj | undefined)?.subscription_details ?? {}) as Obj;
    const meta = (details.metadata ?? {}) as Obj;
    const subscriptionId = str(details.subscription) ?? str(obj.subscription);
    const uid = str(meta.uid) ?? (await uidForCustomer(str(obj.customer)));
    if (!uid) return { handled: false, reason: "no-account" };
    let friendResult: ReferralEventResult | null = null;
    const referrerUid = str(meta.ref);
    if (referrerUid && obj.billing_reason === "subscription_create" && Number(obj.amount_paid ?? 0) > 0 && eliteInvoice(obj, env.STRIPE_PRICE_ELITE)) {
      friendResult = await grantForFriend(env, kv, obj, uid, referrerUid, stripe, now);
    }
    const own = await onReferrerInvoicePaid(kv, obj, uid, subscriptionId, stripe, now);
    return friendResult ?? own ?? { handled: false, reason: "no-referral" };
  }
  if (event.type === "charge.refunded") {
    const pi = str(obj.payment_intent);
    if (!pi || !(obj.refunded === true || Number(obj.amount_refunded ?? 0) > 0)) return { handled: false, reason: "not-refunded" };
    return reverseForPayment(kv, pi, "friend's payment refunded", stripe, now);
  }
  if (event.type === "charge.dispute.created") {
    const pi = str(obj.payment_intent);
    if (!pi) return { handled: false, reason: "no-payment" };
    return reverseForPayment(kv, pi, "friend's payment disputed", stripe, now);
  }
  return { handled: false, reason: "ignored-type" };
}

/** Account deleted: forget its code and referral records (best effort). */
export async function deleteReferralData(kv: KVNamespace, uid: string): Promise<void> {
  const code = await kv.get(mineKey(uid));
  await Promise.all([
    code ? kv.delete(codeKey(code)) : Promise.resolve(),
    kv.delete(mineKey(uid)),
    kv.delete(byKey(uid)),
    kv.delete(statsKey(uid)),
  ]);
}

// ---- is the program switched on? -------------------------------------------------------------

let couponCheck: { at: number; ok: boolean } | null = null;
export function resetCouponCheck() {
  couponCheck = null;
}

/**
 * Both coupons exist (and are valid) in this Stripe mode. Until the owner creates them, invites stay
 * "coming soon" in the app, so nobody is promised a discount Checkout can't give. Cached 10 min per instance.
 */
export async function couponsReady(stripe: StripeCall, now: number): Promise<boolean> {
  if (couponCheck && now - couponCheck.at < 600_000) return couponCheck.ok;
  let ok = false;
  try {
    const [a, b] = await Promise.all([stripe("GET", `/coupons/${FRIEND_COUPON}`), stripe("GET", `/coupons/${REWARD_COUPON}`)]);
    ok = a.ok && b.ok && a.data.valid !== false && b.data.valid !== false;
  } catch {
    ok = false;
  }
  couponCheck = { at: now, ok };
  return ok;
}

// ---- routes --------------------------------------------------------------------------------

type RouteArgs = { request: Request; env: Env; path: string; cors: Record<string, string>; ip: string; now: number; stripeReady: boolean; stripe: StripeCall };

/** Handles /referrals/*; returns null for any other path. */
export async function handleReferralRoute(args: RouteArgs): Promise<Response | null> {
  const { request, env, path, cors, ip, now } = args;
  if (path !== "/referrals/me" && path !== "/referrals/claim") return null;
  const noStore = { ...cors, "Cache-Control": "no-store" };
  if (!env.SENTIA_KV) return errorJson(503, "Referrals aren't available right now.", cors);
  const kv = env.SENTIA_KV;
  if (!claimBurst.check(ip, now).ok) return errorJson(429, "Too many requests. Please wait a minute.", cors);
  const auth = await authenticate(request, env, now);
  if (!auth) return errorJson(401, "Sign in to use invites.", cors);
  const { user } = auth;

  if (path === "/referrals/me" && request.method === "GET") {
    const code = await ensureCode(kv, user);
    const [stats, by, done] = await Promise.all([readStats(kv, user.id), readJsonKey<{ code: string }>(kv, byKey(user.id)), kv.get(doneKey(user.id))]);
    return json(
      {
        code,
        url: inviteUrl(env, code),
        active: args.stripeReady && (await couponsReady(args.stripe, now)),
        friendDiscountCents: FRIEND_DISCOUNT_CENTS,
        rewardCents: REWARD_CENTS,
        ...summarize(stats, now),
        // The friend side: an invite this account used, and whether its $5 can still apply.
        referredBy: by ? { code: by.code, discountAvailable: !user.billing?.customerId && !done } : null,
      },
      200,
      noStore,
    );
  }

  if (path === "/referrals/claim" && request.method === "POST") {
    const body = (await readJson(request, 500)) as Obj | null;
    const result = await claimCode(kv, user, body?.code, now);
    if (!result.ok) return json({ error: result.error, reason: result.reason }, result.status, noStore);
    return json({ ok: true, code: result.code, already: Boolean(result.already), discount: { plan: "elite", amountOffCents: FRIEND_DISCOUNT_CENTS } }, 200, noStore);
  }

  return errorJson(405, "Method not allowed.", cors);
}
