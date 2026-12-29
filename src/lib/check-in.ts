// Daily check-in + plan streak (Dec 28, 2026). Pure helpers, unit-tested in check-in.test.ts.
//
// After each market day the user answers one templated question on Home ("Did today's trades follow
// your plan?" yes/no + an optional note). The plan streak is the number of market days in a row
// they checked in and said yes. Weekends and NYSE holidays are skipped (they never break it), and
// today doesn't break it until it's over: the streak counts through the last market day until today's
// check-in is in. A missed market day or a "no" starts it over. Dates are New York market dates.
// No AI calls: every line is a template from the user's own trades, plan and report card.
// Stored in achievements.checkIns (optional, no schema version bump).
import { formatCurrency, formatShareCount } from "./format";
import { MARKET_HOLIDAYS, newYorkClock } from "./market-calendar";
import type { AppState, Transaction } from "./types";

export type CheckIn = { date: string; followed: boolean; note?: string; at: string };

/** Check-ins kept (about half a year of market days); older ones roll off. */
export const MAX_CHECK_INS = 130;
export const CHECK_IN_NOTE_MAX = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;

function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** A regular trading day: Monday to Friday and not an NYSE full-day holiday (early closes count). */
export function isMarketDate(date: string): boolean {
  const wd = weekdayOf(date);
  return wd !== 0 && wd !== 6 && !MARKET_HOLIDAYS.has(date);
}

/** The market day before `date` (never `date` itself). */
export function previousMarketDate(date: string): string {
  let d = shiftDate(date, -1);
  for (let i = 0; i < 15 && !isMarketDate(d); i += 1) d = shiftDate(d, -1);
  return d;
}

/** The first market day after `date`. */
export function nextMarketDate(date: string): string {
  let d = shiftDate(date, 1);
  for (let i = 0; i < 15 && !isMarketDate(d); i += 1) d = shiftDate(d, 1);
  return d;
}

/** Today's New York market date. */
export function marketToday(now: number): string {
  return newYorkClock(new Date(now)).date;
}

export function checkInsOf(state: Pick<AppState, "achievements">): CheckIn[] {
  const list = (state.achievements as { checkIns?: CheckIn[] }).checkIns;
  return Array.isArray(list) ? list : [];
}

/** Plan streak: market days in a row with a "yes" check-in, counted back from today (or the last market day while today is still open). */
export function planStreak(checkIns: readonly CheckIn[], now: number): number {
  const byDate = new Map(checkIns.map((c) => [c.date, c]));
  const today = marketToday(now);
  let d = isMarketDate(today) && byDate.has(today) ? today : previousMarketDate(today);
  let streak = 0;
  for (let i = 0; i <= checkIns.length; i += 1) {
    const c = byDate.get(d);
    if (!c || !c.followed) break;
    streak += 1;
    d = previousMarketDate(d);
  }
  return streak;
}

/** Longest streak ever (for the "best" line). */
export function bestPlanStreak(checkIns: readonly CheckIn[]): number {
  const yes = new Set(checkIns.filter((c) => c.followed).map((c) => c.date));
  let best = 0;
  for (const date of yes) {
    if (yes.has(previousMarketDate(date))) continue; // not the start of a run
    let n = 0;
    let d = date;
    while (yes.has(d) && n <= yes.size) {
      n += 1;
      d = nextMarketDate(d);
    }
    best = Math.max(best, n);
  }
  return best;
}

export type CheckInTarget = {
  /** The market date the check-in is for. */
  date: string;
  /** True when it's today's; false for a catch-up of the last market day (seen on a weekend/holiday). */
  today: boolean;
  /** The check-in already saved for that date, if any. */
  done: CheckIn | null;
};

/**
 * Which day the Home card asks about. On a market day: today. On a weekend or holiday: the last market
 * day, while it has no check-in (a catch-up); once it has one, that one is shown as done. Before the
 * account existed nothing is asked.
 */
export function checkInTarget(state: Pick<AppState, "achievements">, now: number): CheckInTarget {
  const list = checkInsOf(state);
  const today = marketToday(now);
  const find = (date: string) => list.find((c) => c.date === date) ?? null;
  if (isMarketDate(today)) return { date: today, today: true, done: find(today) };
  const last = previousMarketDate(today);
  return { date: last, today: false, done: find(last) };
}

function nyDateOf(iso: string): string {
  return newYorkClock(new Date(iso)).date;
}

/** Filled buys and sells on a New York market date, oldest first. */
export function tradesOn(transactions: readonly Transaction[], date: string): Transaction[] {
  // Not the system starter rebalance (Dec 29, 2026; STARTER_NOTES.rebalance).
  return transactions.filter((tx) => (tx.type === "buy" || tx.type === "sell") && tx.note !== "Starter rebalance (20% guide)" && nyDateOf(tx.createdAt) === date);
}

function dayName(date: string, today: boolean): string {
  if (today) return "today";
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
}

export type CheckInPrompt = { question: string; context: string[] };

/** The templated question and up to two context lines from the user's own trades, plan and report card. */
export function checkInPrompt(state: Pick<AppState, "transactions" | "reports">, target: Pick<CheckInTarget, "date" | "today">): CheckInPrompt {
  const day = dayName(target.date, target.today);
  const Day = day.charAt(0).toUpperCase() + day.slice(1);
  const trades = tradesOn(state.transactions, target.date);
  const context: string[] = [];
  const last = trades.at(-1);
  if (last) {
    const verb = last.type === "buy" ? "Bought" : "Sold";
    const what = `${verb} ${formatShareCount(last.shares ?? 0)} ${last.symbol ?? ""} at ${formatCurrency(last.price ?? 0)}`.replace(/\s+/g, " ");
    context.push(trades.length > 1 ? `${trades.length} trades ${day}. Last: ${what}.` : `${Day}: ${what}.`);
    if (last.plan?.exit) context.push(`Your exit plan: ${last.plan.exit}`);
    else if (last.type === "buy") context.push("No plan written for this one. Next time, jot down why and when you'd sell.");
    return { question: `Did ${day === "today" ? "today's" : `${day}'s`} trades follow your plan?`, context };
  }
  const tip = [...(state.reports ?? [])].sort((a, b) => a.week.localeCompare(b.week)).at(-1)?.tip;
  context.push("Sitting out counts, if that was the plan.");
  if (tip) context.push(`This week's focus: ${tip.replace(/^next week:\s*/i, "")}`);
  return { question: `No trades ${day}. Did you stick to your plan?`, context };
}

/** Templated reply after a check-in (no AI). */
export function checkInReflection(followed: boolean, streak: number): string {
  if (!followed) return "Thanks for being honest. Spotting a slip is how discipline grows. Tomorrow starts a fresh streak.";
  if (streak <= 1) return "Nice. Day 1 of your plan streak. Check in after the next market day to keep it going.";
  if (streak % 5 === 0) return `${streak} market days in a row on plan. That's a real habit forming.`;
  return `${streak} market days in a row on plan. Keep it going.`;
}

/** Add or replace the check-in for `date` (a market date not after today). Returns the new list, newest kept. */
export function withCheckIn(list: readonly CheckIn[], input: { date: string; followed: boolean; note?: string }, now: number): CheckIn[] {
  if (!DATE_RE.test(input.date) || !isMarketDate(input.date)) throw new Error("Check-ins are for market days only.");
  if (input.date > marketToday(now)) throw new Error("You can't check in for a day that hasn't happened yet.");
  const note = (input.note ?? "").trim().slice(0, CHECK_IN_NOTE_MAX);
  const entry: CheckIn = { date: input.date, followed: input.followed, at: new Date(now).toISOString(), ...(note ? { note } : {}) };
  return [...list.filter((c) => c.date !== input.date), entry].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_CHECK_INS);
}

// ---- reminder (per device) -------------------------------------------------------------------

/** Reminder times, ET (HHMM, all after the 4 PM close). Keep in sync with worker/src/checkin-reminder.ts. */
export const REMINDER_SLOTS = ["1630", "1700", "1800", "1900", "2000", "2100"] as const;
export type ReminderSlot = (typeof REMINDER_SLOTS)[number];
export const DEFAULT_REMINDER_SLOT: ReminderSlot = "1630";

/** This device's reminder (localStorage): the chosen time and when the server last got it. */
export const REMINDER_STORAGE_KEY = "sentia.checkInReminder.v1";
export type LocalReminder = { slot: ReminderSlot; syncedAt: number };

export function isReminderSlot(v: unknown): v is ReminderSlot {
  return typeof v === "string" && (REMINDER_SLOTS as readonly string[]).includes(v);
}

export function readLocalReminder(storage: Pick<Storage, "getItem"> | null): LocalReminder | null {
  try {
    const raw = storage?.getItem(REMINDER_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<LocalReminder>;
    return isReminderSlot(v.slot) && typeof v.syncedAt === "number" ? { slot: v.slot, syncedAt: v.syncedAt } : null;
  } catch {
    return null;
  }
}

/** Re-send this device's reminder to the server after this long (its copy there expires after 60 days). */
export const REMINDER_REFRESH_MS = 7 * DAY;

export function slotLabel(slot: string): string {
  const h = Number(slot.slice(0, 2));
  const m = slot.slice(2);
  return `${h % 12 || 12}:${m} ${h >= 12 ? "PM" : "AM"} ET`;
}
