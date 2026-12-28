// Privacy-friendly usage counts. OFF until the user accepts (first-run notice or
// Settings). When on, only a page name or one of a few named events is sent to the
// Sentia API, which adds them to anonymous daily totals. No cookies, no IDs, no
// portfolio data, no free text. With no API configured nothing is ever sent.
//
// Do Not Track / Global Privacy Control: when the browser sends either signal, nothing is ever
// sent (even if counts were allowed earlier) and the consent notice isn't shown.
//
// Funnel and day-7 return (Dec 28, 2026), still without any ID: the device remembers, only in its
// own storage, which funnel steps it has already counted and the local day it last counted a visit.
// It sends each funnel step once, and once a day a "visit" with two coarse buckets: the week this
// device was first seen (e.g. 2026-W52) and how many days ago that was (d0, d1, d2-6, d7-13, d14-29,
// d30+). The server only adds 1 to a daily total for that bucket. Steps taken before the user
// answers the notice wait on the device and are sent only if they allow counts; "No thanks" erases them.
import { apiConfigured, apiUrl, subscribeApiLink } from "./api-config";
import { ensureFirstSeen } from "./survey";

/** Named actions. Keep in sync with worker/src/usage.ts. */
export const ANALYTICS_EVENTS = [
  "trade_placed",
  "thesis_created",
  "time_machine_finished",
  "coach_asked",
  "feedback_sent",
  "report_card_viewed",
  "league_created",
  "league_joined",
  "share_used",
  "signup_email",
  "signup_google",
  "signup_apple",
] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/** Funnel steps, each counted at most once per device. */
export const FUNNEL_STEPS = ["landing", "signup", "guest_start", "setup_done", "setup_skipped", "first_trade", "day7_return"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

export const RETURN_BUCKETS = ["d0", "d1", "d2-6", "d7-13", "d14-29", "d30+"] as const;
export type ReturnBucket = (typeof RETURN_BUCKETS)[number];

export type Consent = "granted" | "denied" | "unset";
export const CONSENT_KEY = "sentia.analytics.v1";
/** This device's own funnel memory (never sent as such). Removed on "No thanks" and by Delete data. */
export const USAGE_KEY = "sentia.usage.v1";

type Queued =
  | { name: "page_view"; page: string }
  | { name: AnalyticsEvent }
  | { name: `funnel_${FunnelStep}` }
  | { name: "visit"; cohort: string; bucket: ReturnBucket };

type UsageMemory = { steps: FunnelStep[]; pending: FunnelStep[]; lastVisit: string | null };

const listeners = new Set<() => void>();
let queue: Queued[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let flushInstalled = false;
const FLUSH_MS = 10_000;
const MAX_QUEUE = 25;

// ---- pure helpers (unit-tested) ---------------------------------------------------------------

type PrivacyNav = { doNotTrack?: string | null; globalPrivacyControl?: boolean } | undefined;

/** True when the browser asks sites not to track (Do Not Track "1" or Global Privacy Control). */
export function privacySignalFrom(nav: PrivacyNav, win?: { doNotTrack?: string | null }): boolean {
  if (nav?.globalPrivacyControl === true) return true;
  return nav?.doNotTrack === "1" || nav?.doNotTrack === "yes" || win?.doNotTrack === "1";
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar day, YYYY-MM-DD. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** ISO week of a local day, e.g. "2026-W52" (weeks start Monday; week 1 holds the year's first Thursday). */
export function cohortWeek(ms: number): string {
  const d = new Date(ms);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${pad(week)}`;
}

/** Whole local calendar days from first seen to now. */
export function daysSince(firstSeenMs: number, nowMs: number): number {
  const a = new Date(firstSeenMs);
  const b = new Date(nowMs);
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.max(0, Math.round((ub - ua) / 86_400_000));
}

export function returnBucket(days: number): ReturnBucket {
  if (days <= 0) return "d0";
  if (days === 1) return "d1";
  if (days <= 6) return "d2-6";
  if (days <= 13) return "d7-13";
  if (days <= 29) return "d14-29";
  return "d30+";
}

/**
 * What to send for today's visit: nothing if this device already counted today; otherwise one
 * "visit" in its cohort/bucket, plus the day-7 return step the first time it comes back 7–13 days in.
 */
export function visitPlan(mem: UsageMemory, firstSeenMs: number, nowMs: number): { send: Queued[]; mem: UsageMemory } {
  const today = localDay(nowMs);
  if (mem.lastVisit === today) return { send: [], mem };
  const bucket = returnBucket(daysSince(firstSeenMs, nowMs));
  const send: Queued[] = [{ name: "visit", cohort: cohortWeek(firstSeenMs), bucket }];
  let steps = mem.steps;
  if (bucket === "d7-13" && !steps.includes("day7_return")) {
    send.push({ name: "funnel_day7_return" });
    steps = [...steps, "day7_return"];
  }
  return { send, mem: { ...mem, steps, lastVisit: today } };
}

// ---- consent --------------------------------------------------------------------------------

export function readConsent(): Consent {
  try {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === "granted" || v === "denied" ? v : "unset";
  } catch {
    return "unset";
  }
}

export function setConsent(value: "granted" | "denied") {
  try {
    localStorage.setItem(CONSENT_KEY, value);
  } catch {
    // Storage blocked: the choice lasts for this tab only.
  }
  memoryConsent = value;
  if (value === "denied") {
    queue = [];
    try {
      localStorage.removeItem(USAGE_KEY);
    } catch {
      // nothing stored
    }
  } else {
    sendPendingSteps();
  }
  for (const l of listeners) l();
}

let memoryConsent: Consent | null = null;
function consent(): Consent {
  return memoryConsent ?? readConsent();
}

export function subscribeConsent(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Does this browser send Do Not Track or Global Privacy Control? Then nothing is ever sent. */
export function browserAsksNotToTrack(): boolean {
  if (typeof navigator === "undefined") return false;
  return privacySignalFrom(navigator as PrivacyNav, typeof window === "undefined" ? undefined : (window as { doNotTrack?: string | null }));
}

/** Can analytics run at all on this build? (needs the Sentia API) */
export function analyticsAvailable(): boolean {
  return apiConfigured();
}

/** Counts may be collected: allowed by the user, no DNT/GPC (sending also waits for the API, below). */
function allowed(): boolean {
  return typeof window !== "undefined" && consent() === "granted" && !browserAsksNotToTrack();
}

/** Counts may be sent right now: allowed, and the app has reached the Sentia API (/health). */
function canSend(): boolean {
  return allowed() && analyticsAvailable();
}

// The app links to the built-in API only after /health answers, a moment after the first render.
// Anything counted before that waits in memory (or, for funnel steps, on the device) and goes then.
let linkWatch = false;
function watchApiLink() {
  if (linkWatch || typeof window === "undefined") return;
  linkWatch = true;
  subscribeApiLink(() => {
    sendPendingSteps();
    if (visitWanted) trackVisit();
    flush();
  });
}
let visitWanted = false;

/** Strip query/hash and the deployment base path so only the page name is counted. */
export function pageName(pathname: string, basePath: string = process.env.NEXT_PUBLIC_BASE_PATH ?? ""): string {
  let path = pathname.split(/[?#]/)[0] || "/";
  if (basePath && path.startsWith(basePath)) path = path.slice(basePath.length) || "/";
  return path.replace(/\/+$/, "") || "/";
}

// ---- device memory --------------------------------------------------------------------------

function readMemory(): UsageMemory {
  try {
    const raw = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "null") as Partial<UsageMemory> | null;
    const ok = (x: unknown): FunnelStep[] => (Array.isArray(x) ? x.filter((s): s is FunnelStep => (FUNNEL_STEPS as readonly string[]).includes(s)) : []);
    return { steps: ok(raw?.steps), pending: ok(raw?.pending), lastVisit: typeof raw?.lastVisit === "string" ? raw.lastVisit : null };
  } catch {
    return { steps: [], pending: [], lastVisit: null };
  }
}

function writeMemory(mem: UsageMemory) {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(mem));
  } catch {
    // Storage blocked: steps may be counted again next time; totals stay anonymous.
  }
}

function sendPendingSteps() {
  if (!canSend()) {
    watchApiLink();
    return;
  }
  const mem = readMemory();
  if (!mem.pending.length) return;
  for (const step of mem.pending) enqueue({ name: `funnel_${step}` });
  writeMemory({ ...mem, steps: [...new Set([...mem.steps, ...mem.pending])], pending: [] });
}

// ---- sending --------------------------------------------------------------------------------

function enqueue(item: Queued) {
  if (!allowed()) return;
  watchApiLink();
  if (queue.length >= MAX_QUEUE * 2) queue.shift(); // API never reached: keep only the newest
  queue.push(item);
  if (!flushInstalled) {
    flushInstalled = true;
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());
  }
  if (!analyticsAvailable()) return; // sent once the API link is up
  if (queue.length >= MAX_QUEUE) {
    flush();
    return;
  }
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

export function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (queue.length === 0) return;
  if (!allowed()) {
    queue = [];
    return;
  }
  if (!analyticsAvailable()) return; // waits for the API link (watchApiLink)
  while (queue.length) send(queue.splice(0, MAX_QUEUE));
}

function send(events: Queued[]) {
  const body = JSON.stringify({ events });
  try {
    // A beacon survives the page closing. text/plain keeps it a simple request (no preflight); it
    // carries no cookies for the API (the API sets none).
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(apiUrl("/event"), new Blob([body], { type: "text/plain" }))) return;
    void fetch(apiUrl("/event"), { method: "POST", headers: { "Content-Type": "text/plain" }, body, keepalive: true, credentials: "omit" }).catch(() => undefined);
  } catch {
    // Analytics must never break the app.
  }
}

export function trackPageView(pathname: string) {
  enqueue({ name: "page_view", page: pageName(pathname) });
}

export function track(name: AnalyticsEvent) {
  enqueue({ name });
  if (name === "trade_placed") trackFunnel("first_trade");
}

/**
 * Count a funnel step once per device. Before the user has answered the notice it waits on the
 * device (sent if they allow counts, erased if not); never kept with DNT/GPC or after "No thanks".
 */
export function trackFunnel(step: FunnelStep) {
  if (typeof window === "undefined" || browserAsksNotToTrack() || consent() === "denied") return;
  const mem = readMemory();
  if (mem.steps.includes(step) || mem.pending.includes(step)) return;
  writeMemory({ ...mem, pending: [...mem.pending, step] });
  sendPendingSteps();
}

export type SignupMethod = "email" | "google" | "apple";

/** A new account was created: counts the "signup" funnel step (once per device) and how it was made. */
export function trackSignup(method: SignupMethod) {
  track(`signup_${method}`);
  trackFunnel("signup");
}

/** Once per local day: a "visit" in this device's first-seen week + days-since bucket (and day-7 return). */
export function trackVisit(now: number = Date.now()) {
  if (!allowed()) return;
  if (!analyticsAvailable()) {
    visitWanted = true;
    watchApiLink();
    return;
  }
  visitWanted = false;
  const first = ensureFirstSeen(now);
  const plan = visitPlan(readMemory(), first, now);
  if (!plan.send.length) return;
  writeMemory(plan.mem);
  for (const item of plan.send) enqueue(item);
}
