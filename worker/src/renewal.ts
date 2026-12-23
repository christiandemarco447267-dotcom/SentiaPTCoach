// Renewal reminder emails for paid plans (Base / Elite).
//
// Stripe sends an `invoice.upcoming` event a few days before a subscription renews (the lead
// time is set in the Stripe dashboard: Billing → Subscriptions → "Upcoming renewal events").
// The verified webhook (billing.ts) hands that event here, and we email the subscriber through
// Resend with the amount, the renewal date and a link to manage or cancel the plan.
//
// Never throws, never sends twice for the same subscription period, and never emails about a
// plan that is already set to cancel or an invoice with nothing to pay.

import { getUser, type UserRecord } from "./auth";
import type { Env } from "./env";
import { DEFAULT_SITE_URL, emailConfigured, sendEmail, SUPPORT_EMAIL, type OutgoingEmail } from "./mailer";
import type { PlanId } from "./plans";
import { trimTrailingSlashes } from "./text";

export const RENEWAL_SENT_TTL_S = 45 * 86_400;
const PLAN_NAMES: Record<Exclude<PlanId, "free">, string> = { base: "Base", elite: "Elite" };

export type RenewalResult = { sent: boolean; reason?: string };

type Obj = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** "$4.99" for usd; "14.99 EUR" style for anything else. */
export function formatAmount(cents: number, currency: string): string {
  const cur = (currency || "usd").toUpperCase();
  const value = (cents / 100).toFixed(2);
  return cur === "USD" ? `$${value}` : `${value} ${cur}`;
}

/** "December 10, 2026" (UTC, so the date never shifts by time zone). */
export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}

/** The subscription id on an invoice (older API: invoice.subscription; basil: invoice.parent.subscription_details). */
export function invoiceSubscriptionId(inv: Obj): string | undefined {
  const direct = inv.subscription;
  if (typeof direct === "string") return direct;
  if (direct && typeof direct === "object") return str((direct as Obj).id);
  const parent = (inv.parent ?? {}) as Obj;
  const details = (parent.subscription_details ?? {}) as Obj;
  const sub = details.subscription;
  if (typeof sub === "string") return sub;
  if (sub && typeof sub === "object") return str((sub as Obj).id);
  return undefined;
}

/** Price ids on the invoice lines (older API: line.price; basil: line.pricing.price_details.price). */
export function invoicePriceIds(inv: Obj): string[] {
  const lines = ((inv.lines as { data?: Obj[] } | undefined)?.data ?? []) as Obj[];
  const ids: string[] = [];
  for (const line of lines) {
    const price = line.price as Obj | string | undefined;
    if (typeof price === "string") ids.push(price);
    else if (price && typeof price === "object" && str(price.id)) ids.push(price.id as string);
    const details = ((line.pricing as Obj | undefined)?.price_details ?? {}) as Obj;
    const p = details.price;
    if (typeof p === "string") ids.push(p);
    else if (p && typeof p === "object" && str((p as Obj).id)) ids.push((p as Obj).id as string);
  }
  return ids;
}

/** When the card will be charged: next payment attempt, else the new period's start, else the invoice period end. */
export function renewalTime(inv: Obj): number | undefined {
  const next = num(inv.next_payment_attempt);
  if (next) return next;
  const lines = ((inv.lines as { data?: Obj[] } | undefined)?.data ?? []) as Obj[];
  const start = num((lines[0]?.period as Obj | undefined)?.start);
  if (start) return start;
  return num(inv.period_end);
}

export function manageLink(env: Env): string {
  const site = trimTrailingSlashes((env.SITE_URL ?? "").trim() || DEFAULT_SITE_URL);
  return `${site}/app/settings/#plan`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function renewalEmail(input: { to: string; name?: string; plan: Exclude<PlanId, "free">; amount: string; date: string; link: string }): OutgoingEmail {
  const planName = PLAN_NAMES[input.plan];
  const hello = input.name ? `Hi ${input.name},` : "Hi,";
  const subject = `Your Sentia ${planName} plan renews on ${input.date}`;
  const lines = [
    hello,
    "",
    `This is a reminder that your Sentia ${planName} plan renews automatically on ${input.date}.`,
    `You'll be charged ${input.amount} (plus any applicable tax) to the payment method on file.`,
    "",
    "You don't need to do anything to keep your plan.",
    "",
    `To change your plan, update your card, or cancel before the renewal, open Settings → Plan & billing in Sentia and choose "Manage billing":`,
    input.link,
    "",
    "If you cancel, you keep your plan until the end of the period you've already paid for.",
    "",
    `Questions? Reply to this email or write to ${SUPPORT_EMAIL}.`,
    "",
    "Sentia — paper-trading practice. No real money is traded.",
  ];
  const text = lines.join("\n");
  const link = escapeHtml(input.link);
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f1b2e;font-size:16px;line-height:1.5;">
<div style="max-width:520px;margin:0 auto;">
<p>${escapeHtml(hello)}</p>
<p>This is a reminder that your Sentia <strong>${escapeHtml(planName)}</strong> plan renews automatically on <strong>${escapeHtml(input.date)}</strong>.<br>
You'll be charged <strong>${escapeHtml(input.amount)}</strong> (plus any applicable tax) to the payment method on file.</p>
<p>You don't need to do anything to keep your plan.</p>
<p>To change your plan, update your card, or cancel before the renewal, open <strong>Settings → Plan &amp; billing</strong> in Sentia and choose "Manage billing":<br>
<a href="${link}" style="color:#7c3aed;">${link}</a></p>
<p>If you cancel, you keep your plan until the end of the period you've already paid for.</p>
<p style="color:#6b6480;font-size:14px;">Questions? Reply to this email or write to <a href="mailto:${SUPPORT_EMAIL}" style="color:#7c3aed;">${SUPPORT_EMAIL}</a>.<br>Sentia — paper-trading practice. No real money is traded.</p>
</div></body></html>`;
  return { to: input.to, subject, html, text };
}

const sentKey = (subId: string, at: number) => `billing:renewal-sent:${subId}:${at}`;

/** Handle a verified `invoice.upcoming` event: email the subscriber once per renewal. */
export async function sendRenewalReminder(
  env: Env,
  kv: KVNamespace,
  inv: Obj,
  planForPrice: (priceId: unknown) => Exclude<PlanId, "free"> | null,
  f: typeof fetch = fetch,
): Promise<RenewalResult> {
  if (!emailConfigured(env)) return { sent: false, reason: "email-off" };
  const amount = num(inv.amount_due) ?? num(inv.total) ?? 0;
  if (amount <= 0) return { sent: false, reason: "nothing-due" };
  const plan = invoicePriceIds(inv).map((id) => planForPrice(id)).find(Boolean) ?? null;
  if (!plan) return { sent: false, reason: "unknown-price" };
  const when = renewalTime(inv);
  if (!when) return { sent: false, reason: "no-date" };

  const customer = str(inv.customer);
  let user: UserRecord | null = null;
  if (customer) {
    const uid = await kv.get(`billing:cust:${customer}`);
    if (uid) user = await getUser(kv, uid);
  }
  if (user?.billing?.cancelAtPeriodEnd || user?.billing?.status === "canceled") return { sent: false, reason: "canceling" };
  const to = user?.email || str(inv.customer_email);
  if (!to) return { sent: false, reason: "no-email" };

  const subId = invoiceSubscriptionId(inv) ?? user?.billing?.subscriptionId ?? customer ?? "unknown";
  const key = sentKey(subId, when);
  if (await kv.get(key)) return { sent: false, reason: "already-sent" };

  const email = renewalEmail({
    to,
    name: user?.name?.trim() || undefined,
    plan,
    amount: formatAmount(amount, str(inv.currency) ?? "usd"),
    date: formatDate(when),
    link: manageLink(env),
  });
  const ok = await sendEmail(env, email, f);
  if (!ok) return { sent: false, reason: "send-failed" };
  await kv.put(key, "1", { expirationTtl: RENEWAL_SENT_TTL_S });
  return { sent: true };
}
