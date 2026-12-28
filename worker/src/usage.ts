// Dec 28, 2026: funnel, feature-use and day-7-return counts for POST /event (see events.ts).
// Same rules as the rest of /event: named events only, added to one anonymous counter document per
// day. No IPs, cookies, user IDs or free text. A "visit" carries two coarse buckets chosen by the
// app (the ISO week the device was first seen, and how many days ago that was); the server only
// checks them against fixed patterns and adds 1 to that bucket's daily total.
// Keep the names in sync with src/lib/analytics.ts.

export const FEATURE_EVENTS = ["report_card_viewed", "league_created", "league_joined", "share_used"] as const;
// "signup" counts every new account (email, Google or Apple; passkeys only sign in to an existing
// account). Profile setup ends as either "setup_done" (finished every step) or "setup_skipped".
export const FUNNEL_STEPS = ["landing", "signup", "guest_start", "setup_done", "setup_skipped", "first_trade", "day7_return"] as const;
/** How each new account was created (one per new account, alongside funnel_signup). */
export const SIGNUP_METHODS = ["email", "google", "apple"] as const;
export const SIGNUP_METHOD_EVENTS = SIGNUP_METHODS.map((m) => `signup_${m}` as const);
export const FUNNEL_EVENTS = FUNNEL_STEPS.map((s) => `funnel_${s}` as const);
export const VISIT_EVENT = "visit";
export const RETURN_BUCKETS = ["d0", "d1", "d2-6", "d7-13", "d14-29", "d30+"] as const;

/** Extra named events /event accepts (added to EVENT_NAMES in events.ts). */
export const USAGE_EVENT_NAMES: readonly string[] = [...FEATURE_EVENTS, ...FUNNEL_EVENTS, ...SIGNUP_METHOD_EVENTS, VISIT_EVENT];

/** Extra pages counted by name (anything else is "other"). */
export const USAGE_PAGES = ["/app/report-card", "/app/journal", "/app/challenges"] as const;

const COHORT_RE = /^(20[2-9]\d)-W(0[1-9]|[1-4]\d|5[0-3])$/;

/** "2026-W52|d7-13" for a valid visit, else null (the visit is still counted under events.visit). */
export function cohortKey(item: { cohort?: unknown; bucket?: unknown }): string | null {
  const { cohort, bucket } = item;
  if (typeof cohort !== "string" || !COHORT_RE.test(cohort)) return null;
  if (typeof bucket !== "string" || !(RETURN_BUCKETS as readonly string[]).includes(bucket)) return null;
  return `${cohort}|${bucket}`;
}

type Day = { day: string; events: Record<string, number>; pages: Record<string, number>; cohorts?: Record<string, number> };

export type UsageSummary = {
  from: string;
  to: string;
  pageViews: Record<string, number>;
  funnel: { step: string; devices: number }[];
  features: Record<string, number>;
  /** new accounts by how they were created */
  signupMethods: Record<string, number>;
  otherEvents: Record<string, number>;
  /** visits by first-seen week → days-since bucket → count (one per device per day) */
  returns: Record<string, Record<string, number>>;
};

const add = (into: Record<string, number>, key: string, n: number) => void (into[key] = (into[key] ?? 0) + n);

/** Totals over the days returned by readStats, shaped for reading. */
export function summarize(days: Day[]): UsageSummary {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const pageViews: Record<string, number> = {};
  const events: Record<string, number> = {};
  const returns: Record<string, Record<string, number>> = {};
  for (const d of sorted) {
    for (const [k, v] of Object.entries(d.pages ?? {})) add(pageViews, k, v);
    for (const [k, v] of Object.entries(d.events ?? {})) add(events, k, v);
    for (const [k, v] of Object.entries(d.cohorts ?? {})) {
      const [week, bucket] = k.split("|");
      if (!week || !bucket) continue;
      add((returns[week] ??= {}), bucket, v);
    }
  }
  const features: Record<string, number> = {};
  for (const name of ["coach_asked", ...FEATURE_EVENTS]) features[name] = events[name] ?? 0;
  const funnel = FUNNEL_STEPS.map((step) => ({ step, devices: events[`funnel_${step}`] ?? 0 }));
  const signupMethods = Object.fromEntries(SIGNUP_METHODS.map((m) => [m, events[`signup_${m}`] ?? 0]));
  const known = new Set<string>([...Object.keys(features), ...FUNNEL_EVENTS, ...SIGNUP_METHOD_EVENTS, "page_view"]);
  const otherEvents = Object.fromEntries(Object.entries(events).filter(([k]) => !known.has(k)));
  const sortedPages = Object.fromEntries(Object.entries(pageViews).sort((a, b) => b[1] - a[1]));
  return { from: sorted[0]?.day ?? "", to: sorted.at(-1)?.day ?? "", pageViews: sortedPages, funnel, features, signupMethods, otherEvents, returns };
}
