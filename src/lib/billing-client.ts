// Client for paid plans (Stripe Checkout / Customer Portal through the Sentia API).
// Nothing here grants a plan: the plan only changes when Stripe's signed webhook reaches the
// Worker, and the app reads it back from /auth/me.
import { apiUrl } from "./api-config";
import { BASE_PATH } from "./asset";
import { isNativeBuild } from "./platform";
import { accountApi, AccountError, currentToken, updateAccount, type PublicAccount } from "./sentia-accounts";
import type { PlanId } from "./plans";
import { pendingReferral } from "./referrals";

export const LAUNCHING_SOON = "Paid plans are launching soon. Nothing has been charged.";

/**
 * Can this build sell a plan? Not in the App Store / Google Play apps: Apple and Google require
 * their own in-app purchase for digital subscriptions, so the store builds never show a buy button
 * (see STORE_RELEASE.md → Subscriptions).
 */
export function purchasesAllowed(native: boolean = isNativeBuild()): boolean {
  return !native;
}

export type BillingAvailability = "unknown" | "available" | "launching-soon";

/** Ask the API whether Stripe is configured (/health → billing). Unreachable = launching soon. */
export async function fetchBillingAvailability(f: typeof fetch = fetch): Promise<BillingAvailability> {
  try {
    const res = await f(apiUrl("/health"), { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(6000) });
    if (!res.ok) return "launching-soon";
    const body = (await res.json()) as { billing?: unknown };
    return body.billing === true ? "available" : "launching-soon";
  } catch {
    return "launching-soon";
  }
}

/** Address Stripe sends people back to (this site, including the GitHub Pages base path). */
export function returnBase(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const { protocol, origin } = window.location;
  return protocol === "https:" || protocol === "http:" ? `${origin}${BASE_PATH}` : undefined;
}

export class BillingError extends Error {
  constructor(
    message: string,
    readonly kind: "launching-soon" | "signed-out" | "use-portal" | "discount-unavailable" | "failed",
  ) {
    super(message);
    this.name = "BillingError";
  }
}

function toBillingError(error: unknown): BillingError {
  if (error instanceof AccountError) {
    if (error.status === 503) return new BillingError(LAUNCHING_SOON, "launching-soon");
    if (error.status === 401) return new BillingError("Sign in with a confirmed email to choose a plan.", "signed-out");
    if (error.status === 409 && error.body?.usePortal) return new BillingError(error.message, "use-portal");
    // The invite's $5 couldn't be applied: no checkout opened; the person can wait or skip the discount.
    if (error.status === 409 && error.body?.discountUnavailable) return new BillingError(error.message, "discount-unavailable");
    return new BillingError(error.message, "failed");
  }
  return new BillingError("Something went wrong. Please try again.", "failed");
}

/**
 * Start Stripe Checkout for a plan; resolves with the Checkout URL to open. `skipDiscount` is only sent
 * after the person chose "continue at the regular price" when their invite discount couldn't be applied.
 */
export async function startCheckout(plan: Exclude<PlanId, "free">, opts: { skipDiscount?: boolean } = {}): Promise<string> {
  const token = currentToken();
  if (!token) throw new BillingError("Sign in with a confirmed email to choose a plan.", "signed-out");
  try {
    const { url } = await accountApi<{ url: string }>("/billing/checkout", {
      method: "POST",
      token,
      body: { plan, returnBase: returnBase(), ref: pendingReferral() ?? undefined, ...(opts.skipDiscount ? { skipDiscount: true } : {}) },
    });
    return url;
  } catch (error) {
    throw toBillingError(error);
  }
}

/** Open the Stripe Customer Portal (change plan, update card, cancel). */
export async function openBillingPortal(): Promise<string> {
  const token = currentToken();
  if (!token) throw new BillingError("Sign in to manage billing.", "signed-out");
  try {
    const { url } = await accountApi<{ url: string }>("/billing/portal", { method: "POST", token, body: { returnBase: returnBase() } });
    return url;
  } catch (error) {
    throw toBillingError(error);
  }
}

/** Only ever send the browser to Stripe's own pages. */
export function isStripeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "checkout.stripe.com" || u.hostname === "billing.stripe.com");
  } catch {
    return false;
  }
}

/** Re-read the account (and so its plan) from the server, e.g. after returning from Checkout. */
export async function refreshAccountPlan(): Promise<PublicAccount | null> {
  const token = currentToken();
  if (!token) return null;
  try {
    const { account } = await accountApi<{ account: PublicAccount }>("/auth/me", { token });
    updateAccount(account);
    return account;
  } catch {
    return null;
  }
}

/**
 * Ask the server to re-check this account's subscription with Stripe (a missed or late payment
 * notice can't leave a paid plan switched off). Falls back to a plain re-read when the check fails.
 */
export async function syncAccountPlan(): Promise<PublicAccount | null> {
  const token = currentToken();
  if (!token) return null;
  try {
    const { account } = await accountApi<{ account: PublicAccount }>("/billing/sync", { method: "POST", token, body: {} });
    updateAccount(account);
    return account;
  } catch {
    return refreshAccountPlan();
  }
}

/** A paid plan whose renewal date passed a day ago without an update looks out of date: worth a Stripe check. */
export function planLooksStale(billing: { status?: string; renewsAt?: string; hasBilling?: boolean } | null | undefined, now: number = Date.now()): boolean {
  if (!billing?.hasBilling || !billing.renewsAt) return false;
  const renews = Date.parse(billing.renewsAt);
  return Number.isFinite(renews) && now - renews > 86_400_000;
}

/** Today's AI coach use: { plan, used, limit } (null when the API can't say). */
export async function fetchCoachUsage(): Promise<{ plan: PlanId; used: number; limit: number } | null> {
  try {
    return await accountApi<{ plan: PlanId; used: number; limit: number }>("/coach/usage", { token: currentToken() });
  } catch {
    return null;
  }
}
