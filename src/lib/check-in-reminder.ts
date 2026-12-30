// Daily check-in reminder on this device (Dec 28, 2026): an optional push on market days at a chosen
// time after the close (ET). OFF by default; Settings → Daily check-in reminder. Needs a signed-in
// account (any plan) and a browser that can receive pushes (on iPhone: added to the Home Screen).
// The server keeps only the push subscription under the chosen time (worker/src/checkin-reminder.ts).
import { apiUrl } from "./api-config";
import { isReminderSlot, readLocalReminder, slotLabel, REMINDER_REFRESH_MS, REMINDER_STORAGE_KEY, type LocalReminder, type ReminderSlot } from "./check-in";
import { requestNotificationPermission, type NotifySupport } from "./notify";
import { backgroundPushConfigured, ensurePushSubscription } from "./push";
import { currentToken } from "./sentia-accounts";

/** Longest a reminder change may wait on the network or the push service before it gives up (Dec 29, 2026). */
export const REMINDER_TIMEOUT_MS = 12_000;
const TIMEOUT_MESSAGE = "That took too long. Check your connection and try again.";

/** Rejects with a plain message when `p` hasn't settled within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number = REMINDER_TIMEOUT_MS, message: string = TIMEOUT_MESSAGE): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(id);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

// Lets the Home card and Settings show the same on/off state the moment either one changes it.
const CHANGE_EVENT = "sentia:check-in-reminder";
export function subscribeReminder(cb: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === REMINDER_STORAGE_KEY) cb();
  };
  window.addEventListener(CHANGE_EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}
/** The slot this device has on, or null (stable string for useSyncExternalStore). */
export const reminderSlotSnapshot = (): ReminderSlot | null => localReminder()?.slot ?? null;

/** Why the reminder can or can't be turned on here, in the order a person can fix it. */
export type ReminderAvailability = "ok" | "ios-home-screen" | "unsupported" | "denied" | "signed-out";

export function reminderAvailability(input: { supported: boolean; iosHomeScreen: boolean; permission: NotifySupport; signedIn: boolean }): ReminderAvailability {
  if (input.iosHomeScreen) return "ios-home-screen";
  if (!input.supported) return "unsupported";
  if (input.permission === "denied") return "denied";
  if (!input.signedIn) return "signed-out";
  return "ok";
}

/** One short plain sentence for each state that can't show a working toggle. */
export function reminderHelp(a: ReminderAvailability): string {
  switch (a) {
    case "ios-home-screen":
      return "On iPhone, add Sentia to your Home Screen to get reminders: tap Share, then Add to Home Screen, and open Sentia from there.";
    case "unsupported":
      return "This browser can't receive reminders. Try Chrome, Edge, Firefox or Safari.";
    case "denied":
      return "Notifications are blocked for Sentia. Allow them in your browser or phone settings (on iPhone: Settings → Notifications → Sentia), then come back.";
    case "signed-out":
      return "Sign in to get a daily check-in reminder.";
    default:
      return "";
  }
}

/** "Weekdays 4:30 PM ET": the card's one-line summary of when the reminder comes. */
export function reminderSummary(slot: ReminderSlot): string {
  return `Weekdays ${slotLabel(slot)}`;
}

function store(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function localReminder(): LocalReminder | null {
  return readLocalReminder(store());
}

function writeLocal(value: LocalReminder | null) {
  try {
    if (value) store()?.setItem(REMINDER_STORAGE_KEY, JSON.stringify(value));
    else store()?.removeItem(REMINDER_STORAGE_KEY);
  } catch {
    // storage blocked: the server copy still works until it expires
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHANGE_EVENT));
}

async function post(path: string, body: unknown, auth: boolean): Promise<void> {
  const token = auth ? currentToken() : null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REMINDER_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      credentials: "omit",
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch {
    throw new Error(ctrl.signal.aborted ? TIMEOUT_MESSAGE : "Can't reach Sentia right now. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = `The reminder server answered ${res.status}.`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }
}

/** Turn the reminder on (or move it to another time). Throws a plain message. */
export async function enableReminder(slot: ReminderSlot): Promise<void> {
  if (!isReminderSlot(slot)) throw new Error("Pick one of the reminder times.");
  if (!backgroundPushConfigured()) throw new Error("This browser can't receive reminders. On iPhone, add Sentia to your Home Screen first.");
  if (!currentToken()) throw new Error("Sign in to turn on the daily reminder.");
  const permission = await requestNotificationPermission();
  if (permission === "denied") throw new Error("Notifications are blocked for this site. Allow them in your browser or phone settings, then try again.");
  if (permission !== "granted") throw new Error("Notifications aren't available here. On iPhone, add Sentia to your Home Screen first.");
  const sub = await withTimeout(ensurePushSubscription());
  const prev = localReminder()?.slot;
  await post("/push/reminder", { subscription: sub.toJSON(), slot, ...(prev && prev !== slot ? { prev } : {}) }, true);
  writeLocal({ slot, syncedAt: Date.now() });
}

/** Turn it off on this device (keeps the browser subscription if background alerts use it). */
export async function disableReminder(): Promise<void> {
  const current = localReminder();
  writeLocal(null);
  if (!backgroundPushConfigured()) return;
  const sub = await withTimeout(navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()));
  if (sub) await post("/push/reminder/off", { endpoint: sub.endpoint, ...(current ? { slot: current.slot } : {}) }, false);
}

/** Re-send the registration once a week while it's on (the server copy expires after 60 days). Never throws. */
export async function refreshReminderIfDue(now: number = Date.now()): Promise<void> {
  const current = localReminder();
  if (!current || now - current.syncedAt < REMINDER_REFRESH_MS || !backgroundPushConfigured() || !currentToken()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return;
    await post("/push/reminder", { subscription: sub.toJSON(), slot: current.slot }, true);
    writeLocal({ slot: current.slot, syncedAt: now });
  } catch {
    // try again next visit
  }
}
