// Daily check-in reminder (Dec 28, 2026): an optional Web Push on market days at a time the user picks
// (after the close, ET). OFF by default; turned on per device in Settings → Daily check-in reminder.
// Free for every signed-in plan (background price alerts stay Elite).
//
//   POST /push/reminder      { subscription, slot: "1630", prev?: "1800" }   signed in
//   POST /push/reminder/off  { endpoint, slot? }
//
// Storage: KV "remind:<slot>:<sha256(endpoint)>" with the push subscription as the key's metadata, so
// one cron run lists a slot and sends without reading each key. Expires after 60 days unless the app
// refreshes it (it does at most once a week while the reminder is on). Nothing else is stored:
// no account id, no name, no portfolio.
//
// Sending: the 5-minute cron (wrangler.toml "*/5 * * * *") on market days (no weekends, no NYSE
// holidays) sends a slot's reminders 5 and 10 minutes after the slot time, half of the slot each run
// (split by the key hash), at most REMINDER_PER_PASS each, which keeps a run under Workers Free's 50
// outbound requests. Workers Paid allows 1,000: raise REMINDER_PER_PASS then.
import type { Env } from "./env";
import { intVar } from "./env";
import { MARKET_HOLIDAYS, newYorkClock } from "./market-calendar";
import { pushConfigured, recordKey, sendPush, validateSubscribe, type PushSubscriptionJSON } from "./push";

/** Reminder times (ET, 24-hour HHMM), all after the 4 PM close. Keep in sync with src/lib/check-in.ts. */
export const REMINDER_SLOTS = ["1630", "1700", "1800", "1900", "2000", "2100"] as const;
export type ReminderSlot = (typeof REMINDER_SLOTS)[number];
export const DEFAULT_REMINDER_SLOT: ReminderSlot = "1630";
export const REMINDER_TTL_SECONDS = 60 * 86_400;
export const REMINDER_PER_PASS = 40;
/** Minutes after the slot time the two send passes run. */
export const REMINDER_PASS_OFFSETS = [5, 10] as const;

export const isSlot = (v: unknown): v is ReminderSlot => typeof v === "string" && (REMINDER_SLOTS as readonly string[]).includes(v);
const slotMinutes = (slot: ReminderSlot) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(2));

export async function reminderKey(slot: ReminderSlot, endpoint: string): Promise<string> {
  return `remind:${slot}:${(await recordKey(endpoint)).slice("push:".length)}`;
}

/** Is this New York date a regular trading day? (weekday, not an NYSE full-day holiday) */
export function isMarketDay(date: string, weekday: string): boolean {
  return weekday !== "Sat" && weekday !== "Sun" && !MARKET_HOLIDAYS.has(date);
}

type Meta = { e: string; p: string; a: string };

export async function saveReminder(kv: KVNamespace, sub: PushSubscriptionJSON, slot: ReminderSlot, prev: ReminderSlot | null): Promise<void> {
  const key = await reminderKey(slot, sub.endpoint);
  const meta: Meta = { e: sub.endpoint, p: sub.keys.p256dh, a: sub.keys.auth };
  const metaFits = JSON.stringify(meta).length <= 1000; // KV metadata limit is 1,024 bytes
  await kv.put(key, JSON.stringify(sub), { expirationTtl: REMINDER_TTL_SECONDS, ...(metaFits ? { metadata: meta } : {}) });
  if (prev && prev !== slot) await kv.delete(await reminderKey(prev, sub.endpoint));
}

export async function deleteReminder(kv: KVNamespace, endpoint: string, slot: ReminderSlot | null): Promise<void> {
  const slots = slot ? [slot] : [...REMINDER_SLOTS];
  for (const s of slots) await kv.delete(await reminderKey(s, endpoint));
}

/** Which slot and pass (0 or 1) a cron minute (New York) sends, or null. */
export function reminderPassAt(minutes: number): { slot: ReminderSlot; pass: number } | null {
  for (const slot of REMINDER_SLOTS) {
    const i = REMINDER_PASS_OFFSETS.findIndex((o) => slotMinutes(slot) + o === minutes);
    if (i >= 0) return { slot, pass: i };
  }
  return null;
}

export function reminderMessage(date: string): { title: string; body: string; tag: string; url: string } {
  return {
    title: "Sentia daily check-in",
    body: "Market's closed. Did today's trades follow your plan? Tap to check in and keep your plan streak.",
    tag: `sentia-checkin-${date}`,
    url: "app/?checkin=1",
  };
}

export type ReminderRun = { slot: string | null; listed: number; sent: number; removed: number; skipped: string | null };

/** One cron run (every 5 minutes). Sends only on market days at a slot's pass minutes. Never throws. */
export async function runReminderPass(env: Env, now: number = Date.now(), f: typeof fetch = fetch): Promise<ReminderRun> {
  const out: ReminderRun = { slot: null, listed: 0, sent: 0, removed: 0, skipped: null };
  const kv = env.SENTIA_KV;
  if (!kv || !pushConfigured(env)) return { ...out, skipped: "push not configured" };
  const clock = newYorkClock(new Date(now));
  const at = reminderPassAt(clock.minutes);
  if (!at) return { ...out, skipped: "not a send minute" };
  if (!isMarketDay(clock.date, clock.weekday)) return { ...out, slot: at.slot, skipped: "market closed today" };
  out.slot = at.slot;
  const cap = intVar(env.REMINDER_PER_PASS, REMINDER_PER_PASS, 1, 900);
  const prefix = `remind:${at.slot}:`;
  try {
    let cursor: string | undefined;
    do {
      const page = await kv.list<Meta>({ prefix, cursor, limit: 1000 });
      for (const k of page.keys) {
        out.listed += 1;
        const hash = k.name.slice(prefix.length);
        if (parseInt(hash.slice(0, 2), 16) % REMINDER_PASS_OFFSETS.length !== at.pass) continue;
        if (out.sent + out.removed >= cap) continue;
        let sub: PushSubscriptionJSON | null = null;
        const m = k.metadata;
        if (m && typeof m.e === "string") sub = { endpoint: m.e, keys: { p256dh: m.p, auth: m.a } };
        else sub = (await kv.get(k.name, "json")) as PushSubscriptionJSON | null;
        if (!sub) continue;
        const parsed = validateSubscribe({ subscription: sub, alerts: [] });
        if (!parsed.ok) {
          await kv.delete(k.name);
          out.removed += 1;
          continue;
        }
        try {
          const status = await sendPush(parsed.sub, reminderMessage(clock.date), env, f, now);
          if (status === 404 || status === 410) {
            await kv.delete(k.name);
            out.removed += 1;
          } else if (status >= 200 && status < 300) out.sent += 1;
        } catch {
          // a push service hiccup skips this one today
        }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  } catch (error) {
    console.error(`[reminder] pass failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (out.sent || out.removed) console.log("check-in reminders", JSON.stringify(out));
  return out;
}
