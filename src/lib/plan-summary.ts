// Settings → Plan & billing: the words under the plan name. Pure so it can be unit-tested.
import { PLANS, type PlanId } from "./plans";

export type BillingView = { status?: string; renewsAt?: string; cancelAtPeriodEnd?: boolean; hasBilling?: boolean; comp?: boolean } | null | undefined;

function formatDate(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

/** Complimentary access granted by Sentia (no charge, no renewal, nothing to cancel). */
export function isComplimentary(plan: PlanId, billing: BillingView): boolean {
  return plan !== "free" && billing?.comp === true;
}

/** { title, price, detail } for the current plan. */
export function planSummary(plan: PlanId, billing: BillingView): { title: string; price: string; detail: string } {
  const info = PLANS[plan];
  if (plan === "free") return { title: info.name, price: "$0", detail: "Free includes the core practice app, 5 AI coach chats a day and your latest 10 journal entries." };
  if (isComplimentary(plan, billing)) return { title: `${info.name} · Complimentary`, price: "No charge", detail: `Complimentary ${info.name} from Sentia. Nothing is billed and there's nothing to renew.` };
  const renews = formatDate(billing?.renewsAt);
  const detail =
    billing?.cancelAtPeriodEnd && renews
      ? `Cancelled. You keep ${info.name} until ${renews}, then move to Free.`
      : billing?.status === "past_due"
        ? "Your last payment didn't go through. Update your card in Manage billing to keep your plan."
        : renews
          ? `Renews on ${renews}. Cancel anytime.`
          : "Renews monthly. Cancel anytime.";
  return { title: info.name, price: `${info.priceLabel} / month + tax`, detail };
}
