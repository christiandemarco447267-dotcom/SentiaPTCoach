// Weekly trade recap email (opt-in, Dec 21, 2026).
//
//   GET  /account/recap            (Bearer) → { enabled, eligible, reason?, email }
//   POST /account/recap            (Bearer) { enabled: boolean } → same shape
//   GET  /recap/unsubscribe?u=&t=  one-click unsubscribe from the email body (signed link, no sign-in)
//   POST /recap/unsubscribe?u=&t=  RFC 8058 one-click (List-Unsubscribe-Post) from mail apps
//   GET  /admin/recap/preview?email=…[&format=html]   owner only: dry run for one account, sends nothing
//   POST /admin/recap/test  { email, to? }            owner only: sends ONE recap of that account to its own address
//                                                     (or to: "owner" → the owner inbox, ERROR_ALERT_TO / christian@sentiacoach.com)
//   POST /admin/recap/run   { dry: true }             owner only: what the next batch would do (dry only)
//   GET  /admin/recap/status                          owner only: this week's progress + recent run log
//   cron RECAP_CRON                                   the weekly batch (every 2 minutes, Saturday + Sunday mornings ET)
//
// Opt-in only: an account gets the email after it turns on "Weekly recap email" in Settings, and only
// while its address is verified. Default is off.
//
// Storage (SENTIA_KV):
//   recap:u:<uid>        → { at }            one key per opted-in account (toggle = 1 write / 1 delete)
//   recap:wk:<weekId>    → WeekProgress      which accounts got this week's recap + a run log (1 write per run),
//                                            and `last`: the week each account last got one (carried week to week)
//   recap:mo:<YYYY-MM>   → sent this month   (1 write per run that sent something)
//
// Budgets (Resend Pro since Dec 23, 2026: 50,000 emails a month for ALL Sentia email, no daily limit;
// verification, password reset, billing notices and error alerts share it):
//   RECAP_PER_MONTH 40,000  = 5 weekends × 8,000 (the most weekends a month can have), leaving ≥ 10,000 a
//                             month for transactional mail.
//   RECAP_PER_DAY   4,000   = 8,000 a weekend (Saturday + Sunday).
//   RECAP_PER_RUN   35      sent with ONE Resend batch call per run (the batch API takes ≤ 100), so the recap
//                           makes ≤ 1 Resend request every 2 minutes, far under Resend's 2-requests-a-second
//                           rate limit even alongside transactional mail.
// The cron runs every 2 minutes for 4 hours on Saturday and Sunday mornings: 120 runs a day × 35 = 4,200,
// so the daily budget is reachable. Small runs keep each invocation within Workers Free limits (10 ms CPU,
// 50 subrequests: a run reads ~3 small keys per account and writes at most 2). Accounts that don't fit this
// week are logged as skipped ("cap") and simply wait for next week.
//
// F51 (Dec 23, 2026): on Resend's free plan the caps were 15 / 60 / 1,500 (about 120 people a weekend); raised
// for Resend Pro so every opted-in member gets the recap each weekend. Fairness is kept: the week's progress
// record remembers the week each account last got one, and the accounts that have waited longest go first
// (ties in an order that changes weekly), so if the caps ever bind nobody misses out week after week. The caps
// can be changed without a code change (vars RECAP_PER_RUN / RECAP_PER_DAY / RECAP_PER_MONTH in wrangler.toml).
// Past a few thousand subscribers, Workers Free's daily KV list/write limits are the next bound (Workers Paid lifts them).
//
// Nothing here is investment advice: the email reports paper-trading numbers and a habit tip.

import { authenticate, getUser, isVerified, sha256Hex, toB64url, type UserRecord } from "./auth";
import { readState } from "./account-state";
import { errorJson, isAdmin, json, readJson } from "./http";
import { emailConfigured, emailFrom, RESEND_ENDPOINT, SUPPORT_EMAIL, type OutgoingEmail } from "./mailer";
import { kvCounter, MemoryRateLimiter } from "./ratelimit";
import { intVar, type Env } from "./env";

/**
 * Every 2 minutes from 13:00 to 16:58 UTC on Saturday and Sunday = 8–noon Eastern (9 AM–1 PM in summer).
 * One cron trigger, 120 runs a day (240 a weekend). Runs with nothing pending send and write nothing.
 * Cloudflare's day-of-week field is 1–7 or SUN–SAT (it rejects "0"), so the days are named.
 */
export const RECAP_CRON = "*/2 13-16 * * SAT,SUN";
/** Recap runs per weekend day (RECAP_CRON). */
export const RECAP_RUNS_PER_DAY = 120;
/** Resend's batch API takes at most 100 emails per call. */
export const RESEND_BATCH_MAX = 100;
/** Resend Pro plan: emails a month across all Sentia email (recaps + transactional). */
export const RESEND_MONTHLY_QUOTA = 50_000;
/** Matches the recap trigger however Cloudflare echoes it back (case / spacing). */
export const isRecapCron = (cron: string) => cron.replace(/\s+/g, " ").trim().toUpperCase() === RECAP_CRON;
export const RECAP_PER_RUN = 35;
export const RECAP_PER_DAY = 4_000;
export const RECAP_PER_MONTH = 40_000;
/** Most opted-in accounts one weekend's batch looks at (KV lists 1,000 keys per call). */
export const RECAP_MAX_SUBSCRIBERS = 10_000;
/** Accounts with no saved activity for this long are skipped (no point emailing a dormant account). */
export const RECAP_INACTIVE_MS = 45 * 86_400_000;
export const RESEND_BATCH_ENDPOINT = `${RESEND_ENDPOINT}/batch`;
export const SITE = "https://sentiacoach.com";
export const API_BASE = "https://api.sentiacoach.com";
/** Owner inbox for admin test recaps (same default as the app error alerts). */
export const OWNER_EMAIL = "christian@sentiacoach.com";
/** Owner-only test sends are clearly marked (internal mail; real recaps never use a caps prefix). */
export const RECAP_TEST_PREFIX = "SENTIA TEST: ";

const DAY = 86_400_000;
const subKey = (uid: string) => `recap:u:${uid}`;
const weekKey = (weekId: string) => `recap:wk:${weekId}`;
const monthKey = (month: string) => `recap:mo:${month}`;
const SUB_PREFIX = "recap:u:";

/** The batch caps in effect (defaults fit Resend Pro with room for transactional mail; vars can change them). */
export function recapLimits(env: Env) {
  return {
    perRun: intVar(env.RECAP_PER_RUN, RECAP_PER_RUN, 1, RESEND_BATCH_MAX),
    perDay: intVar(env.RECAP_PER_DAY, RECAP_PER_DAY, 1, RESEND_MONTHLY_QUOTA),
    perMonth: intVar(env.RECAP_PER_MONTH, RECAP_PER_MONTH, 1, RESEND_MONTHLY_QUOTA),
  };
}

/** A stable, week-dependent sort key, so the order of a week's batch rotates. */
function rotation(uid: string, week: string): number {
  let h = 2166136261;
  for (const ch of `${week}|${uid}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** This week's pending accounts: longest since their last recap first (never = first), ties in this week's order. */
export function recapOrder(pending: string[], week: string, lastSent: Readonly<Record<string, string>>): string[] {
  const last = (u: string) => lastSent[u] ?? "";
  return [...pending].sort((a, b) => (last(a) < last(b) ? -1 : last(a) > last(b) ? 1 : 0) || rotation(a, week) - rotation(b, week) || (a < b ? -1 : 1));
}

const toggleBurst = new MemoryRateLimiter(10, 60_000);
const unsubBurst = new MemoryRateLimiter(30, 60_000);
export function resetRecapLimiters() {
  for (const l of [toggleBurst, unsubBurst]) (l as unknown as { hits: Map<string, unknown> }).hits.clear();
}

// ---- dates (Eastern time) ----------------------------------------------------------------

const etParts = (t: number) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { y: get("year"), m: get("month"), d: get("day"), wd: get("weekday") };
};
export const etDate = (t: number) => {
  const p = etParts(t);
  return `${p.y}-${p.m}-${p.d}`;
};
const etShort = (t: number) => new Date(t).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });

/** The recap week a run belongs to: the Eastern date of its Saturday (a Sunday run finishes Saturday's batch). */
export function recapWeekId(now: number): string {
  const wd = etParts(now).wd;
  const back = wd === "Sun" ? 1 : wd === "Sat" ? 0 : ({ Mon: 2, Tue: 3, Wed: 4, Thu: 5, Fri: 6 } as Record<string, number>)[wd] ?? 0;
  return etDate(now - back * DAY);
}

// ---- the numbers ------------------------------------------------------------------------

type Tx = {
  type?: string;
  symbol?: string;
  amount?: number;
  realizedGain?: number;
  note?: string;
  mood?: string;
  plan?: { why?: string; exit?: string };
  review?: { rating?: number; lesson?: string; reviewedAt?: string };
  edits?: unknown[];
  createdAt?: string;
};
type Snap = { t: string; value: number; spy: number; flow?: number; src?: string };
type DisciplineDay = { d: string; s: number };

export type RecapData = {
  name: string;
  weekLabel: string;
  trades: number;
  buys: number;
  sells: number;
  portfolioValue: number | null;
  valueAsOf: string | null;
  valueAtCost: boolean;
  weekReturnPct: number | null;
  spyReturnPct: number | null;
  discipline: number | null;
  disciplineChange: number | null;
  tip: string;
  lastActivity: number;
  /** Dec 25, 2026: trades this week the user corrected after placing them (the numbers use the corrected values). */
  editedTrades: number;
};

const ms = (iso: unknown) => (typeof iso === "string" ? Date.parse(iso) : Number.NaN);
const round2 = (v: number) => Math.round(v * 100) / 100;
// Not decisions: the seeded starter buys and the one-time starter rebalance sell (Dec 29, 2026).
const isDecision = (tx: Tx) => (tx.type === "buy" || tx.type === "sell") && tx.note !== "Opening position" && tx.note !== "Starter rebalance (20% guide)";
const MOOD_LABEL: Record<string, string> = { confident: "Confident", anxious: "Anxious", bored: "Bored", excited: "Excited", calm: "Calm" };

/** Snapshots of the newest price feed only (same rule as the app's feedSegment). */
function feedSegment(snaps: Snap[]): Snap[] {
  const last = snaps[snaps.length - 1];
  if (!last) return snaps;
  const feed = last.src ?? "demo";
  let start = snaps.length - 1;
  while (start > 0 && (snaps[start - 1]!.src ?? "demo") === feed) start -= 1;
  return snaps.slice(start);
}

/** Time-weighted portfolio return and SPY return over [start, end) (mirrors the app's periodReturns). */
export function weekReturns(all: Snap[], start: number, end: number): { returnPct: number; spyReturnPct: number } | null {
  const snaps = feedSegment(all.filter((s) => s && Number.isFinite(ms(s.t)) && typeof s.value === "number" && typeof s.spy === "number" && s.spy > 0));
  let first = -1;
  for (let i = 0; i < snaps.length; i += 1) {
    if (ms(snaps[i]!.t) <= start) first = i;
    else break;
  }
  if (first < 0) first = snaps.findIndex((s) => ms(s.t) > start && ms(s.t) < end);
  if (first < 0) return null;
  const win = snaps.slice(first).filter((s) => ms(s.t) < end);
  if (win.length < 2) return null;
  let index = 1;
  for (let i = 1; i < win.length; i += 1) {
    const prev = win[i - 1]!;
    const cur = win[i]!;
    const g = prev.value > 0 ? (cur.value - (cur.flow ?? 0)) / prev.value : 1;
    if (Number.isFinite(g) && g > 0) index *= g;
  }
  return { returnPct: round2((index - 1) * 100), spyReturnPct: round2((win[win.length - 1]!.spy / win[0]!.spy - 1) * 100) };
}

/** Discipline Score now and its change vs about a week ago, from the daily scores the app saves with the account. */
export function disciplineTrend(days: unknown, now: number): { score: number | null; change: number | null } {
  const list = (Array.isArray(days) ? days : [])
    .filter((x): x is DisciplineDay => Boolean(x) && typeof x.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.d) && Number.isInteger(x.s) && x.s >= 0 && x.s <= 100)
    .sort((a, b) => a.d.localeCompare(b.d));
  const latest = list[list.length - 1];
  if (!latest) return { score: null, change: null };
  const weekAgo = etDate(now - 7 * DAY);
  // The last score on or before a week ago; else the oldest one at least 4 days old.
  let base: DisciplineDay | undefined;
  for (const x of list) if (x.d <= weekAgo) base = x;
  if (!base) base = list.find((x) => x.d <= etDate(now - 4 * DAY));
  return { score: latest.s, change: base && base !== latest ? latest.s - base.s : null };
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** One coaching tip from the account's own journal and mood tags (habits, never what to buy or sell). */
export function recapTip(txs: Tx[], weekTxs: Tx[], now: number): string {
  const month = txs.filter((t) => isDecision(t) && now - ms(t.createdAt) <= 30 * DAY);
  // 1) Mood tags: the mood whose closed trades lost the most over the last 30 days (2+ closed trades).
  const ordered = [...txs].sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
  const byMood = new Map<string, { n: number; pl: number }>();
  for (const sell of month) {
    if (sell.type !== "sell" || typeof sell.realizedGain !== "number") continue;
    const entry = ordered.filter((o) => o.type === "buy" && o.mood && o.symbol === sell.symbol && ms(o.createdAt) <= ms(sell.createdAt)).pop();
    const mood = entry?.mood ?? sell.mood;
    if (!mood || !MOOD_LABEL[mood]) continue;
    const m = byMood.get(mood) ?? { n: 0, pl: 0 };
    m.n += 1;
    m.pl += sell.realizedGain;
    byMood.set(mood, m);
  }
  const worst = [...byMood.entries()].filter(([, m]) => m.n >= 2 && m.pl < 0).sort((a, b) => a[1].pl - b[1].pl)[0];
  if (worst) {
    const label = MOOD_LABEL[worst[0]];
    return `Your trades tagged “${label}” lost money across ${worst[1].n} closed trades this month. Next week, when you notice that feeling, pause and reread your exit plan before you place the order.`;
  }
  const buys = weekTxs.filter((t) => t.type === "buy");
  const sells = weekTxs.filter((t) => t.type === "sell");
  const unplanned = buys.filter((t) => !(t.plan?.why && t.plan?.exit)).length;
  if (unplanned) {
    return `${unplanned} of ${buys.length} buy${buys.length === 1 ? "" : "s"} this week had no written plan. Next week, answer the three checklist questions (why, exit, risk) before every buy.`;
  }
  const unreviewed = sells.filter((t) => !t.review).length;
  if (unreviewed) {
    return `${unreviewed} closed trade${unreviewed === 1 ? "" : "s"} this week ${unreviewed === 1 ? "has" : "have"} no review yet. One sentence on what you'd repeat or avoid makes the lesson stick.`;
  }
  // 2) Their own words: the most recent lesson from a trade review in the last two weeks.
  const lesson = txs
    .filter((t) => t.review?.lesson && now - ms(t.review.reviewedAt ?? t.createdAt) <= 14 * DAY)
    .sort((a, b) => ms(b.review?.reviewedAt ?? b.createdAt) - ms(a.review?.reviewedAt ?? a.createdAt))[0];
  if (lesson?.review?.lesson) return `Your own lesson from a recent review: “${clip(lesson.review.lesson, 160)}” Keep it in front of you next week.`;
  if (!weekTxs.length) return "No trades this week, and that's fine. Pick one idea from your watchlist and write a short thesis before you trade it, even if you end up not buying.";
  return "Keep doing what worked: plan before you buy, review after you sell, and size each trade so one loss can't hurt much.";
}

/** Build the recap for one account's saved copy (pure; no I/O). */
export function buildRecap(state: Record<string, unknown> | null | undefined, extras: Record<string, unknown> | undefined, user: Pick<UserRecord, "name" | "email">, now: number): RecapData {
  const s = state ?? {};
  const txs = (Array.isArray(s.transactions) ? s.transactions : []).filter((t): t is Tx => Boolean(t) && typeof t === "object") as Tx[];
  const snaps = (Array.isArray(s.snapshots) ? s.snapshots : []) as Snap[];
  const start = now - 7 * DAY;
  const weekTxs = txs.filter((t) => isDecision(t) && ms(t.createdAt) >= start && ms(t.createdAt) < now);
  const lastSnap = [...snaps].reverse().find((x) => x && typeof x.value === "number" && Number.isFinite(ms(x.t)));
  let portfolioValue: number | null = lastSnap ? round2(lastSnap.value) : null;
  let valueAtCost = false;
  if (portfolioValue === null && typeof s.cash === "number") {
    const holdings = Array.isArray(s.holdings) ? (s.holdings as { shares?: number; avgCost?: number }[]) : [];
    portfolioValue = round2(s.cash + holdings.reduce((sum, h) => sum + (Number(h?.shares) || 0) * (Number(h?.avgCost) || 0), 0));
    valueAtCost = holdings.length > 0;
  }
  const perf = weekReturns(snaps, start, now + 1);
  const disc = disciplineTrend((extras?.discipline as { days?: unknown } | undefined)?.days, now);
  const lastActivity = Math.max(ms(s.updatedAt) || 0, ...txs.map((t) => ms(t.createdAt) || 0), lastSnap ? ms(lastSnap.t) : 0);
  const profileName = typeof s.profileName === "string" ? s.profileName.trim() : "";
  const name = clip(profileName || user.name || "there", 40);
  return {
    name,
    weekLabel: `${etShort(start)} – ${etShort(now)}`,
    trades: weekTxs.length,
    buys: weekTxs.filter((t) => t.type === "buy").length,
    sells: weekTxs.filter((t) => t.type === "sell").length,
    portfolioValue,
    valueAsOf: lastSnap ? etShort(ms(lastSnap.t)) : null,
    valueAtCost,
    weekReturnPct: perf?.returnPct ?? null,
    spyReturnPct: perf?.spyReturnPct ?? null,
    discipline: disc.score,
    disciplineChange: disc.change,
    tip: recapTip(txs, weekTxs, now),
    lastActivity,
    editedTrades: weekTxs.filter((t) => Array.isArray(t.edits) && t.edits.length > 0).length,
  };
}

// ---- email ------------------------------------------------------------------------------

const PURPLE = "#7c3aed";
const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}%`;
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : "±0");

export const NOT_ADVICE = "Sentia is a paper-trading practice app. Every trade uses play money, and nothing in this email is investment, financial or tax advice.";

export function recapEmail(to: string, r: RecapData, unsubscribeUrl: string): OutgoingEmail & { headers: Record<string, string> } {
  const vs = r.weekReturnPct !== null && r.spyReturnPct !== null ? round2(r.weekReturnPct - r.spyReturnPct) : null;
  const tiles: [string, string, string][] = [
    ["Trades this week", String(r.trades), r.trades ? `${r.buys} buy${r.buys === 1 ? "" : "s"}, ${r.sells} sell${r.sells === 1 ? "" : "s"}` : "Sitting still counts too"],
    ["Portfolio value", r.portfolioValue === null ? "—" : money(r.portfolioValue), r.valueAtCost ? "at cost (open Sentia for live prices)" : r.valueAsOf ? `as of ${r.valueAsOf}` : "play money"],
    [
      "Your week vs S&P 500",
      r.weekReturnPct === null ? "—" : pct(r.weekReturnPct),
      r.spyReturnPct === null ? "Open Sentia a few times a week to track this" : `S&P 500 (SPY) ${pct(r.spyReturnPct)}${vs === null ? "" : vs > 0.05 ? ` · ahead by ${Math.abs(vs).toFixed(2)} pts` : vs < -0.05 ? ` · behind by ${Math.abs(vs).toFixed(2)} pts` : " · about even"}`,
    ],
    ["Discipline Score", r.discipline === null ? "—" : String(r.discipline), r.disciplineChange === null ? (r.discipline === null ? "Open Sentia to update it" : "change shows next week") : `${signed(r.disciplineChange)} vs last week`],
  ];
  // A week with edited trades says so, so the numbers never look different from an earlier view without a reason.
  const editNote = r.editedTrades
    ? `Includes ${r.editedTrades} trade${r.editedTrades === 1 ? "" : "s"} you edited after placing ${r.editedTrades === 1 ? "it" : "them"}; these numbers use the corrected values.`
    : "";
  const subject = `Your Sentia week: ${r.trades} trade${r.trades === 1 ? "" : "s"}${r.weekReturnPct === null ? "" : `, ${pct(r.weekReturnPct)}`}${r.disciplineChange ? `, Discipline ${signed(r.disciplineChange)}` : ""}`;
  const appUrl = `${SITE}/app/`;
  const settingsUrl = `${SITE}/app/settings/`;
  const tileHtml = tiles
    .map(
      ([label, value, sub]) =>
        `<td width="50%" valign="top" style="padding:6px;"><div style="background:#f6f4fd;border:1px solid #e7e2f7;border-radius:12px;padding:12px 14px;">
<div style="font-size:12px;color:#6b6480;">${esc(label)}</div>
<div style="font-size:22px;font-weight:700;color:#1f1b2e;margin:2px 0;">${esc(value)}</div>
<div style="font-size:12px;color:#6b6480;line-height:1.4;">${esc(sub)}</div></div></td>`,
    );
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f2fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f1b2e;">
  <div style="display:none;max-height:0;overflow:hidden;">${esc(r.tip)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2fb;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden;">
        <tr><td style="background:linear-gradient(135deg,#7c3aed,#4f46e5);background-color:${PURPLE};padding:18px 24px;color:#ffffff;">
          <div style="font-size:20px;font-weight:700;letter-spacing:0.2px;">Sentia</div>
          <div style="font-size:13px;opacity:0.9;">Weekly recap · ${esc(r.weekLabel)}</div>
        </td></tr>
        <tr><td style="padding:24px 18px 4px;">
          <h1 style="margin:0 6px 6px;font-size:21px;line-height:1.3;">Hi ${esc(r.name)}, here's your week</h1>
          <p style="margin:0 6px 14px;font-size:14px;line-height:1.5;color:#3b3550;">Your paper-trading week at a glance.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>${tileHtml[0]}${tileHtml[1]}</tr>
            <tr>${tileHtml[2]}${tileHtml[3]}</tr>
          </table>${editNote ? `
          <p style="margin:8px 6px 0;font-size:12px;line-height:1.5;color:#6b6480;">${esc(editNote)}</p>` : ""}
          <div style="margin:14px 6px 18px;border-left:4px solid ${PURPLE};background:#faf8ff;border-radius:8px;padding:12px 14px;">
            <div style="font-size:12px;font-weight:700;color:${PURPLE};text-transform:uppercase;letter-spacing:0.6px;">Coach tip for next week</div>
            <div style="font-size:15px;line-height:1.5;color:#1f1b2e;margin-top:4px;">${esc(r.tip)}</div>
          </div>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 6px 18px;"><tr><td style="border-radius:999px;background:${PURPLE};">
            <a href="${appUrl}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:999px;">Open Sentia</a>
          </td></tr></table>
        </td></tr>
        <tr><td style="padding:14px 24px 22px;border-top:1px solid #ece9f5;font-size:12px;line-height:1.55;color:#6b6480;">
          ${esc(NOT_ADVICE)}<br><br>
          You get this because you turned on “Weekly recap email” in Settings. <a href="${esc(unsubscribeUrl)}" style="color:${PURPLE};">Unsubscribe in one click</a> or change it in <a href="${settingsUrl}" style="color:${PURPLE};">Settings</a>.<br>
          Questions? Reply to this email or write to <a href="mailto:${SUPPORT_EMAIL}" style="color:${PURPLE};">${SUPPORT_EMAIL}</a>.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  const text = [
    `Sentia weekly recap · ${r.weekLabel}`,
    "",
    `Hi ${r.name}, here's your week.`,
    "",
    ...tiles.map(([l, v, s]) => `${l}: ${v} (${s})`),
    ...(editNote ? [editNote] : []),
    "",
    `Coach tip for next week: ${r.tip}`,
    "",
    `Open Sentia: ${appUrl}`,
    "",
    NOT_ADVICE,
    "",
    `You get this because you turned on "Weekly recap email" in Settings. Unsubscribe in one click: ${unsubscribeUrl}`,
    `Questions? Write to ${SUPPORT_EMAIL}.`,
  ].join("\n");
  return {
    to,
    subject,
    html,
    text,
    headers: { "List-Unsubscribe": `<${unsubscribeUrl}>, <mailto:${SUPPORT_EMAIL}?subject=unsubscribe%20weekly%20recap>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

// ---- unsubscribe tokens -----------------------------------------------------------------

async function hmacKey(env: Env): Promise<CryptoKey | null> {
  const secret = env.RECAP_SECRET?.trim() || (env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 16 ? `recap-unsubscribe-v1:${env.ADMIN_TOKEN}` : "");
  if (!secret) return null;
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function unsubscribeToken(env: Env, uid: string): Promise<string | null> {
  const key = await hmacKey(env);
  if (!key) return null;
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`recap-unsub:${uid}`));
  return toB64url(new Uint8Array(sig)).slice(0, 32);
}

export async function unsubscribeUrl(env: Env, uid: string): Promise<string | null> {
  const t = await unsubscribeToken(env, uid);
  return t ? `${API_BASE}/recap/unsubscribe?u=${encodeURIComponent(uid)}&t=${t}` : null;
}

async function validUnsubscribe(env: Env, uid: string | null, token: string | null): Promise<boolean> {
  if (!uid || !token || !/^u_[A-Za-z0-9_-]{10,40}$/.test(uid)) return false;
  const expected = await unsubscribeToken(env, uid);
  if (!expected || expected.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

// ---- subscriptions ----------------------------------------------------------------------

export async function isSubscribed(kv: KVNamespace, uid: string): Promise<boolean> {
  return (await kv.get(subKey(uid))) !== null;
}
export async function setSubscribed(kv: KVNamespace, uid: string, on: boolean, now: number): Promise<void> {
  if (on) await kv.put(subKey(uid), JSON.stringify({ at: now }));
  else await kv.delete(subKey(uid));
}
/** Called when an account is deleted. */
export async function dropRecapSubscription(kv: KVNamespace, uid: string): Promise<void> {
  await kv.delete(subKey(uid));
}

async function listSubscribers(kv: KVNamespace): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: SUB_PREFIX, cursor, limit: 1000 });
    for (const k of page.keys) ids.push(k.name.slice(SUB_PREFIX.length));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && ids.length < RECAP_MAX_SUBSCRIBERS);
  return ids;
}

// ---- the batch --------------------------------------------------------------------------

export type RunLog = { at: string; dry?: boolean; sent: number; failed: number; skipped: Record<string, number>; left: number };
export type WeekProgress = { week: string; done: string[]; perDay: Record<string, number>; runs: RunLog[]; last?: Record<string, string> };

const readJsonKey = async <T>(kv: KVNamespace, key: string): Promise<T | null> => {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

type Prepared = { uid: string; email: OutgoingEmail & { headers: Record<string, string> } };

/** Load one account and decide: an email to send, or why it's skipped. */
async function prepare(env: Env, kv: KVNamespace, uid: string, now: number): Promise<Prepared | { skip: string }> {
  const user = await getUser(kv, uid);
  if (!user) return { skip: "no-account" };
  if (!isVerified(user) || !user.email) return { skip: "unverified" };
  const rec = await readState(kv, uid);
  if (!rec?.payload?.state) return { skip: "no-data" };
  const recap = buildRecap(rec.payload.state, rec.payload.extras, user, now);
  if (!recap.lastActivity || now - recap.lastActivity > RECAP_INACTIVE_MS) return { skip: "inactive" };
  const link = await unsubscribeUrl(env, uid);
  if (!link) return { skip: "no-signing-key" };
  return { uid, email: recapEmail(user.email, recap, link) };
}

/** Send several emails in ONE Resend call (one subrequest). Returns the count Resend accepted. */
export async function sendBatch(env: Env, emails: (OutgoingEmail & { headers?: Record<string, string> })[], idempotencyKey: string, f: typeof fetch = fetch): Promise<number> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key || !emails.length) return 0;
  try {
    const res = await f(RESEND_BATCH_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey.slice(0, 256) },
      body: JSON.stringify(
        emails.map((e) => ({ from: emailFrom(env), to: [e.to], reply_to: SUPPORT_EMAIL, subject: e.subject, html: e.html, text: e.text, ...(e.headers ? { headers: e.headers } : {}) })),
      ),
    });
    if (!res.ok) return 0;
    const body = (await res.json().catch(() => null)) as { data?: unknown[] } | null;
    return Array.isArray(body?.data) ? Math.min(body.data.length, emails.length) : emails.length;
  } catch {
    return 0;
  }
}

/**
 * One cron run: send this week's recap to up to RECAP_PER_RUN opted-in accounts that haven't had it,
 * within the daily and monthly caps. `dry` computes everything and sends / writes nothing.
 */
export async function runRecapBatch(env: Env, now: number = Date.now(), opts: { dry?: boolean; f?: typeof fetch } = {}): Promise<RunLog & { week: string; wouldSend?: string[] }> {
  const kv = env.SENTIA_KV;
  const week = recapWeekId(now);
  const empty = { at: new Date(now).toISOString(), ...(opts.dry ? { dry: true } : {}), sent: 0, failed: 0, skipped: {} as Record<string, number>, left: 0, week };
  if (!kv || !emailConfigured(env)) return { ...empty, skipped: { "email-off": 1 } };
  const subs = await listSubscribers(kv);
  if (!subs.length) return empty;
  const progress = (await readJsonKey<WeekProgress>(kv, weekKey(week))) ?? { week, done: [], perDay: {}, runs: [] };
  const done = new Set(progress.done);
  // When each account last got a recap: kept on the week's record, started from last week's.
  if (!progress.last) progress.last = (await readJsonKey<WeekProgress>(kv, weekKey(recapWeekId(now - 7 * DAY))))?.last ?? {};
  const lastSent = progress.last;
  const pending = recapOrder(subs.filter((u) => !done.has(u)), week, lastSent);
  if (!pending.length) return empty;
  const { perRun, perDay, perMonth } = recapLimits(env);

  const today = etDate(now);
  const month = today.slice(0, 7);
  const sentToday = progress.perDay[today] ?? 0;
  const sentMonth = Number.parseInt((await kv.get(monthKey(month))) ?? "0", 10) || 0;
  const room = Math.max(0, Math.min(perRun, perDay - sentToday, perMonth - sentMonth));
  const skipped: Record<string, number> = {};
  const skip = (why: string, n = 1) => (skipped[why] = (skipped[why] ?? 0) + n);

  const batch: Prepared[] = [];
  let i = 0;
  // Accounts that are skipped for a lasting reason are marked done for the week so they don't
  // use up later runs; ones that only missed the cap stay pending.
  for (; i < pending.length && batch.length < room && i < perRun * 2; i += 1) {
    const uid = pending[i]!;
    const p = await prepare(env, kv, uid, now);
    if ("skip" in p) {
      skip(p.skip);
      done.add(uid);
    } else batch.push(p);
  }
  const left = pending.length - i;
  if (left > 0 && room < perRun) skip(sentMonth >= perMonth ? "cap-month" : "cap-day", left);

  if (opts.dry) {
    return { ...empty, dry: true, skipped, left, sent: 0, wouldSend: batch.map((b) => b.uid) };
  }

  const accepted = batch.length ? await sendBatch(env, batch.map((b) => b.email), `recap-${week}-${today}-${batch[0]!.uid}`, opts.f) : 0;
  const failed = batch.length - accepted;
  if (accepted) for (const b of batch) done.add(b.uid);
  const log: RunLog = { at: new Date(now).toISOString(), sent: accepted, failed, skipped, left };
  progress.done = [...done].slice(-RECAP_MAX_SUBSCRIBERS);
  if (accepted) {
    const subsSet = new Set(subs);
    const next: Record<string, string> = {};
    for (const [u, w] of Object.entries(lastSent)) if (subsSet.has(u)) next[u] = w; // forget unsubscribed / deleted
    for (const b of batch) next[b.uid] = week;
    progress.last = next;
  }
  progress.perDay[today] = sentToday + accepted;
  progress.runs = [...progress.runs, log].slice(-12);
  // ≤ 2 KV writes per run, and none when a run had nothing to do.
  if (accepted || failed || Object.keys(skipped).length) await kv.put(weekKey(week), JSON.stringify(progress), { expirationTtl: 21 * 86_400 });
  if (accepted) await kv.put(monthKey(month), String(sentMonth + accepted), { expirationTtl: 40 * 86_400 });
  console.log("weekly recap", JSON.stringify({ week, ...log }));
  return { ...log, week };
}

// ---- routes -----------------------------------------------------------------------------

type RouteArgs = { request: Request; env: Env; path: string; cors: Record<string, string>; now: number; url: URL; f?: typeof fetch };

const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Sentia</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0a14;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#ece9f5;padding:20px;">
<main style="max-width:420px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:18px;padding:26px;">
<div style="font-weight:700;font-size:18px;color:#c4b5fd;margin-bottom:10px;">Sentia</div>
<h1 style="font-size:20px;margin:0 0 10px;">${esc(title)}</h1>
<p style="margin:0 0 16px;line-height:1.5;color:#c9c4dc;">${body}</p>
<a href="${SITE}/app/settings/" style="display:inline-block;padding:10px 18px;border-radius:999px;background:linear-gradient(135deg,#7c3aed,#4f46e5);color:#fff;text-decoration:none;font-weight:600;">Open Settings</a>
</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } },
  );

async function accountStatus(env: Env, kv: KVNamespace, user: UserRecord) {
  const verified = isVerified(user);
  const configured = emailConfigured(env);
  return {
    enabled: await isSubscribed(kv, user.id),
    eligible: verified && configured,
    ...(verified ? {} : { reason: "Confirm your email first to get the weekly recap." }),
    ...(configured ? {} : { reason: "Email isn't available on this server right now." }),
    email: user.email,
  };
}

/** Handles /account/recap, /recap/* and /admin/recap/*; null for anything else. */
export async function handleRecapRoute(args: RouteArgs): Promise<Response | null> {
  const { request, env, path, cors, now, url } = args;
  if (path !== "/account/recap" && !path.startsWith("/recap/") && !path.startsWith("/admin/recap/")) return null;
  const kv = env.SENTIA_KV;
  if (!kv) return errorJson(503, "Recaps are not set up on this server.", cors);
  const noStore = { ...cors, "Cache-Control": "no-store" };
  const method = request.method;

  if (path === "/recap/unsubscribe" && (method === "GET" || method === "POST")) {
    const uid = url.searchParams.get("u");
    if (!unsubBurst.check(uid ?? "?", now).ok) return page("Please wait a minute", "Too many requests. Try the link again in a minute.", 429);
    if (!(await validUnsubscribe(env, uid, url.searchParams.get("t")))) {
      return page("That link didn't work", "This unsubscribe link is incomplete or out of date. You can turn the weekly recap off any time in Settings.", 400);
    }
    await setSubscribed(kv, uid as string, false, now);
    if (method === "POST") return new Response(null, { status: 204, headers: cors });
    return page("You're unsubscribed", "You won't get the Sentia weekly recap email any more. You can turn it back on any time in Settings → Weekly recap email.");
  }

  if (path === "/account/recap") {
    const auth = await authenticate(request, env, now);
    if (!auth) return errorJson(401, "Sign in to manage email settings.", cors);
    if (method === "GET") return json(await accountStatus(env, kv, auth.user), 200, noStore);
    if (method !== "POST") return errorJson(404, "Not found.", cors);
    if (!toggleBurst.check(auth.user.id, now).ok) return errorJson(429, "Too many changes. Please wait a minute.", { ...cors, "Retry-After": "60" });
    const body = (await readJson(request, 500)) as { enabled?: unknown } | null;
    if (typeof body?.enabled !== "boolean") return errorJson(400, "Send { enabled: true | false }.", cors);
    if (body.enabled) {
      const status = await accountStatus(env, kv, auth.user);
      if (!status.eligible) return json({ ...status, error: status.reason ?? "Weekly recap isn't available." }, 403, noStore);
    }
    // Only write when it actually changes (KV write budget).
    if ((await isSubscribed(kv, auth.user.id)) !== body.enabled) await setSubscribed(kv, auth.user.id, body.enabled, now);
    return json(await accountStatus(env, kv, auth.user), 200, noStore);
  }

  // ---- owner only -----------------------------------------------------------------------
  if (!isAdmin(request, env)) return errorJson(401, "Unauthorized.", cors);

  const accountFor = async (email: unknown): Promise<UserRecord | null> => {
    if (typeof email !== "string" || !email.includes("@")) return null;
    const uid = await kv.get(`acct:email:${await sha256Hex(email.trim().toLowerCase())}`);
    return uid ? getUser(kv, uid) : null;
  };

  if (path === "/admin/recap/preview" && method === "GET") {
    const user = await accountFor(url.searchParams.get("email"));
    if (!user) return errorJson(404, "No account with that email.", cors);
    const rec = await readState(kv, user.id);
    const recap = buildRecap(rec?.payload?.state, rec?.payload?.extras, user, now);
    const link = (await unsubscribeUrl(env, user.id)) ?? `${API_BASE}/recap/unsubscribe`;
    const email = recapEmail(user.email, recap, link);
    if (url.searchParams.get("format") === "html") return new Response(email.html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    return json({ dryRun: true, subscribed: await isSubscribed(kv, user.id), verified: isVerified(user), recap, subject: email.subject, text: email.text, headers: email.headers }, 200, noStore);
  }

  if (path === "/admin/recap/test" && method === "POST") {
    const body = (await readJson(request, 500)) as { email?: unknown; to?: unknown } | null;
    const user = await accountFor(body?.email);
    if (!user) return errorJson(404, "No account with that email.", cors);
    if (!emailConfigured(env)) return errorJson(503, "Email isn't configured.", cors);
    const cap = await kvCounter(kv, `rl:recaptest:${etDate(now)}`, 5, 86_400);
    if (!cap.ok) return errorJson(429, "Test limit reached for today (5).", cors);
    const rec = await readState(kv, user.id);
    const recap = buildRecap(rec?.payload?.state, rec?.payload?.extras, user, now);
    const link = await unsubscribeUrl(env, user.id);
    if (!link) return errorJson(503, "No signing key for unsubscribe links.", cors);
    // Goes to the account's own address, or (to: "owner") to the owner's alert inbox, never anywhere else.
    const to = body?.to === "owner" ? (env.ERROR_ALERT_TO?.trim() || OWNER_EMAIL) : user.email;
    const email = recapEmail(to, recap, link);
    const subject = `${RECAP_TEST_PREFIX}${email.subject}`;
    const sent = await sendBatch(env, [{ ...email, subject }], `recap-test-${user.id}-${now}`, args.f);
    return json({ sent: sent === 1, to, subject }, sent ? 200 : 502, noStore);
  }

  if (path === "/admin/recap/run" && method === "POST") {
    const body = (await readJson(request, 200)) as { dry?: unknown } | null;
    if (body?.dry !== true) return errorJson(400, "Only dry runs here ({ dry: true }); the cron sends the real batch.", cors);
    return json(await runRecapBatch(env, now, { dry: true }), 200, noStore);
  }

  if (path === "/admin/recap/status" && method === "GET") {
    const week = recapWeekId(now);
    const progress = await readJsonKey<WeekProgress>(kv, weekKey(week));
    const subs = await listSubscribers(kv);
    const month = etDate(now).slice(0, 7);
    return json(
      {
        week,
        subscribers: subs.length,
        doneThisWeek: progress?.done.length ?? 0,
        perDay: progress?.perDay ?? {},
        sentThisMonth: Number.parseInt((await kv.get(monthKey(month))) ?? "0", 10) || 0,
        limits: { ...recapLimits(env), cron: RECAP_CRON },
        runs: progress?.runs ?? [],
      },
      200,
      noStore,
    );
  }

  return errorJson(404, "Not found.", cors);
}
