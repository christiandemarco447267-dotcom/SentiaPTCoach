// Shared facts for the legal pages (Terms, Privacy, Subscriptions, Disclaimer, Acceptable Use,
// Cookies, Accessibility). Keep these in one place so every page says the same thing.
//
// Choices still open for the owner's attorney are switches here, not edits scattered across pages:
//   ARBITRATION_ENABLED         optional individual arbitration + class-action waiver (Terms). OFF:
//                               disputes go to the Maryland courts.
//   MANAGED_PAYMENTS_RESELLER   turn on if Stripe Managed Payments (Link as reseller / merchant of
//                               record) is enabled for Sentia's Stripe account.
//   GOODWILL_REFUND_DAYS        the first-purchase goodwill refund window (0 turns it off).
// A draft build (NEXT_PUBLIC_LEGAL_DRAFT=1) shows every optional clause with an
// "Optional: for attorney decision" label so the attorney can read them in place. Never deploy it.

export const LEGAL_EFFECTIVE_DATE = "December 1, 2026";
export const LEGAL_UPDATED_DATE = "December 1, 2026";

export const OPERATOR_NAME = "Christian DeMarco";
export const OPERATOR_LOCATION = "Silver Spring, Maryland, USA";

export const ARBITRATION_ENABLED = false;
export const MANAGED_PAYMENTS_RESELLER = false;
export const GOODWILL_REFUND_DAYS = 7;

/** Minimum ages: free use (with a parent's permission under 18) and paid plans. */
export const MIN_AGE_FREE = 13;
export const MIN_AGE_PAID = 18;

/** True only in the attorney-review build: optional clauses render with a label. */
export const LEGAL_DRAFT = process.env.NEXT_PUBLIC_LEGAL_DRAFT === "1";

/** Whether an optional clause should render, and whether to label it as a draft option. */
export function optionalClause(enabled: boolean): { show: boolean; draftLabel: boolean } {
  return { show: enabled || LEGAL_DRAFT, draftLabel: LEGAL_DRAFT };
}

/** Every legal page, in the order they appear in footers, the sitemap and the attorney pack. */
export const LEGAL_PAGES = [
  { href: "/terms", label: "Terms of Service", short: "Terms" },
  { href: "/privacy", label: "Privacy Policy", short: "Privacy" },
  { href: "/subscriptions", label: "Subscription, Billing & Refund Policy", short: "Billing" },
  { href: "/disclaimer", label: "Financial & Market Data Disclaimer", short: "Disclaimer" },
  { href: "/acceptable-use", label: "Acceptable Use Policy", short: "Acceptable use" },
  { href: "/cookies", label: "Cookies & Local Storage", short: "Cookies" },
  { href: "/accessibility", label: "Accessibility", short: "Accessibility" },
] as const;
