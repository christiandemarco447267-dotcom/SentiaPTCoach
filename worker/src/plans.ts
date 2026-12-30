// Subscription plans on the server side: which plan an account is on, and the limits that
// follow from it. Keep the ids and the coach limits in sync with src/lib/plans.ts in the app.
//
// The plan lives on the user record (`billing`), written by the Stripe webhook / sync (billing.ts),
// or as complimentary access (`comp`) by the owner's admin script only. Guests and accounts without a live subscription are on "free".

export type PlanId = "free" | "base" | "elite";
export const PLAN_IDS: PlanId[] = ["free", "base", "elite"];

/** What the webhook stores on the user record. */
export type BillingRecord = {
  plan: Exclude<PlanId, "free">;
  /** Stripe subscription status: active, trialing, past_due, canceled, unpaid, incomplete, … */
  status: string;
  customerId?: string;
  subscriptionId?: string;
  /** End of the paid period (ms). */
  currentPeriodEnd?: number;
  cancelAtPeriodEnd?: boolean;
  /**
   * Complimentary access (set by the owner with work/qa-tools/sentia-comp.py, never by Stripe or the app).
   * A comp record is status "active" with no period end, so effectivePlan honors it like any live plan;
   * billing.ts never lets a canceled / deleted / incomplete subscription downgrade it.
   */
  comp?: boolean;
  /** The comp plan itself, kept only while a paid subscription raises `plan` above it (Base comp + paid Elite). */
  compPlan?: Exclude<PlanId, "free">;
  /** Stripe event time (ms) of the last update, so an older event never overwrites a newer one. */
  updatedAt: number;
};

/** Statuses that keep the paid features on (past_due = Stripe is still retrying the card). */
export const PAID_STATUSES = new Set(["active", "trialing", "past_due"]);
/** If a cancellation webhook is ever missed, access still ends this long after the paid period. */
export const GRACE_MS = 3 * 24 * 3600 * 1000;

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as string[]).includes(value);
}

/** The plan an account actually has right now. */
export function effectivePlan(billing: BillingRecord | undefined | null, now: number = Date.now()): PlanId {
  if (!billing || !PAID_STATUSES.has(billing.status)) return "free";
  if (billing.currentPeriodEnd && now > billing.currentPeriodEnd + GRACE_MS) return "free";
  return billing.plan === "elite" || billing.plan === "base" ? billing.plan : "free";
}

const PLAN_RANK: Record<PlanId, number> = { free: 0, base: 1, elite: 2 };
/** The higher of two plans. */
export function higherPlan<A extends PlanId, B extends PlanId>(a: A, b: B): A | B {
  return PLAN_RANK[b] > PLAN_RANK[a] ? b : a;
}

/**
 * What a Stripe update leaves on an account that has complimentary access (prev.comp):
 * - a live paid subscription (active / trialing / past_due) may update the Stripe ids, but the plan is
 *   the higher of the comp plan and the paid plan and comp stays on (no period end, so it never lapses);
 * - anything else (canceled, deleted, incomplete, unpaid, …) never takes it below the comp plan.
 * Without comp the Stripe record is used as is.
 */
export function mergeCompBilling(prev: BillingRecord | undefined | null, next: BillingRecord): BillingRecord {
  if (!prev?.comp) return next;
  const compPlan = prev.compPlan ?? prev.plan;
  const customerId = next.customerId ?? prev.customerId;
  const subscriptionId = next.subscriptionId ?? prev.subscriptionId;
  if (!PAID_STATUSES.has(next.status)) {
    // The paid subscription ended (or never started): back to exactly the comp plan, nothing lower.
    if (prev.plan === compPlan && !prev.compPlan) return prev;
    return { plan: compPlan, status: "active", comp: true, ...(customerId ? { customerId } : {}), ...(subscriptionId ? { subscriptionId } : {}), updatedAt: Math.max(prev.updatedAt, next.updatedAt) };
  }
  const plan = higherPlan(compPlan, next.plan);
  return {
    plan,
    status: "active",
    comp: true,
    ...(plan !== compPlan ? { compPlan } : {}),
    ...(customerId ? { customerId } : {}),
    ...(subscriptionId ? { subscriptionId } : {}),
    updatedAt: Math.max(prev.updatedAt, next.updatedAt),
  };
}

/** Public view of the billing record (no Stripe ids). */
export function publicBilling(billing: BillingRecord | undefined | null, now: number = Date.now()) {
  const plan = effectivePlan(billing, now);
  if (!billing) return { plan, status: "none" as string, hasBilling: false };
  if (billing.comp && plan !== "free") return { plan, status: billing.status, hasBilling: Boolean(billing.customerId), comp: true as const };
  return {
    plan,
    status: billing.status,
    hasBilling: Boolean(billing.customerId),
    ...(billing.currentPeriodEnd ? { renewsAt: new Date(billing.currentPeriodEnd).toISOString() } : {}),
    ...(billing.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : {}),
  };
}

// ---- AI coach limits by plan ----------------------------------------------------------

export const FREE_COACH_PER_DAY = 5;
/** "Unlimited" for paying plans, with a generous fair-use ceiling that protects the AI bill. */
export const PAID_COACH_FAIR_USE = 200;
export const COACH_MAX_TOKENS = { free: 500, base: 500, elite: 900 } as const;
