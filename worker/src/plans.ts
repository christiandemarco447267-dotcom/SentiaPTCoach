// Subscription plans on the server side: which plan an account is on, and the limits that
// follow from it. Keep the ids and the coach limits in sync with src/lib/plans.ts in the app.
//
// The plan lives on the user record (`billing`), written only by the Stripe webhook
// (billing.ts). Guests and accounts without a live subscription are on "free".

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

/** Public view of the billing record (no Stripe ids). */
export function publicBilling(billing: BillingRecord | undefined | null, now: number = Date.now()) {
  const plan = effectivePlan(billing, now);
  if (!billing) return { plan, status: "none" as string, hasBilling: false };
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
