// Daily AI coach allowance by plan, enforced here on the server (the app only mirrors it):
//   free  → COACH_DAILY_LIMIT_FREE (default 5) per account, or per network for guests,
//           plus the per-network guard (COACH_DAILY_LIMIT_PER_IP) and the whole-site cap.
//   base / elite → "unlimited": a fair-use ceiling per account (COACH_DAILY_LIMIT_PAID, default 200),
//           not counted against the whole-site free cap.
//
// F23 (Dec 23, 2026): the per-network guard now applies to guests only. A signed-in free account already
// has its own 5-a-day counter (and sign-ups are capped per network), so a classroom or office of free
// accounts on one Wi-Fi no longer runs out together. Guests may use at most half of the whole-site free
// cap, so signed-in members always keep the other half. When the site cap is reached the owner is alerted
// (/admin/errors + email), since raising COACH_DAILY_LIMIT_TOTAL is a cost decision.
import { intVar, type Env } from "./env";
import { dayKey } from "./http";
import { FREE_COACH_PER_DAY, PAID_COACH_FAIR_USE, type PlanId } from "./plans";
import { ipBucket, kvCounter, kvUncount } from "./ratelimit";
import { reportServerIssue } from "./ops";

/** Whole-site free AI coach chats per day when COACH_DAILY_LIMIT_TOTAL isn't set (Dec 23, 2026: 2,000). */
export const COACH_SITE_CAP_DEFAULT = 2000;

/** The whole-site free cap and the guests' share of it (half). */
export function coachSiteCaps(env: Env): { total: number; guests: number } {
  const total = intVar(env.COACH_DAILY_LIMIT_TOTAL, COACH_SITE_CAP_DEFAULT, 1, 1_000_000);
  return { total, guests: Math.max(1, Math.floor(total / 2)) };
}

export type CoachQuota = { ok: boolean; plan: PlanId; used: number; limit: number; error?: string; upgrade?: boolean };

export function coachLimitFor(env: Env, plan: PlanId): number {
  return plan === "free" ? intVar(env.COACH_DAILY_LIMIT_FREE, FREE_COACH_PER_DAY, 1, 1000) : intVar(env.COACH_DAILY_LIMIT_PAID, PAID_COACH_FAIR_USE, 1, 100_000);
}

async function primaryKey(ip: string, uid: string | null, now: number): Promise<string> {
  return uid ? `rl:coach-acct:${dayKey(now)}:${uid}` : ipBucket(ip, "coach-free", now);
}

/** Read today's usage without counting a question (for the "3 of 5 left" line). */
export async function coachUsage(env: Env, kv: KVNamespace, ip: string, uid: string | null, plan: PlanId, now: number): Promise<CoachQuota> {
  const limit = coachLimitFor(env, plan);
  const used = Number.parseInt((await kv.get(await primaryKey(ip, uid, now))) ?? "0", 10) || 0;
  return { ok: used < limit, plan, used: Math.min(used, limit), limit };
}

/** Count one question, or say why not. */
export async function takeCoachQuestion(env: Env, kv: KVNamespace, ip: string, uid: string | null, plan: PlanId, now: number): Promise<CoachQuota> {
  const limit = coachLimitFor(env, plan);
  const mine = await kvCounter(kv, await primaryKey(ip, uid, now), limit, 86_400);
  if (!mine.ok) {
    const error =
      plan === "free"
        ? `You've used your ${limit} free AI coach chats for today. Upgrade to Base for unlimited chats. The built-in coach still works.`
        : "You've reached today's fair-use limit for the AI coach. It resets tomorrow; the built-in coach still works.";
    return { ok: false, plan, used: mine.count, limit, error, upgrade: plan === "free" };
  }
  if (plan === "free") {
    const { total, guests: guestCap } = coachSiteCaps(env);
    const resting = { ok: false, plan, used: mine.count, limit, error: "The AI coach is resting for today. The built-in coach still works." };
    if (!uid) {
      // Guests: one shared allowance per network, and at most half of the whole-site free cap.
      const perIp = intVar(env.COACH_DAILY_LIMIT_PER_IP, 30, 1, 10_000);
      const net = await kvCounter(kv, await ipBucket(ip, "coach", now), perIp, 86_400);
      if (!net.ok) return { ok: false, plan, used: mine.count, limit, error: "Daily AI coach limit reached. The built-in coach still works.", upgrade: true };
      const guests = await kvCounter(kv, `rl:coach-guest-total:${dayKey(now)}`, guestCap, 86_400);
      if (!guests.ok) return { ...resting, error: "Today's free AI coach chats for guests are used up. Sign in for your own daily chats; the built-in coach still works." };
    }
    const all = await kvCounter(kv, `rl:coach-total:${dayKey(now)}`, total, 86_400);
    if (!all.ok) {
      await reportServerIssue(env, "coach", "Free AI coach daily site cap reached", `COACH_DAILY_LIMIT_TOTAL=${total}`, now).catch(() => undefined);
      return resting;
    }
  }
  return { ok: true, plan, used: mine.count, limit };
}

/**
 * Give back a question counted by a successful takeCoachQuestion (Dec 29, 2026 bug scan): Compare Coach
 * answers that fell back to the built-in explanation (provider failed, stayed empty, or the answer had to be
 * scrubbed) no longer count against the user's daily allowance or the guest / whole-site free caps.
 * Undoes exactly the counters takeCoachQuestion incremented for this plan and identity.
 */
export async function returnCoachQuestion(kv: KVNamespace, ip: string, uid: string | null, plan: PlanId, now: number): Promise<number> {
  const used = await kvUncount(kv, await primaryKey(ip, uid, now), 86_400);
  if (plan === "free") {
    if (!uid) {
      await kvUncount(kv, await ipBucket(ip, "coach", now), 86_400);
      await kvUncount(kv, `rl:coach-guest-total:${dayKey(now)}`, 86_400);
    }
    await kvUncount(kv, `rl:coach-total:${dayKey(now)}`, 86_400);
  }
  return used;
}
