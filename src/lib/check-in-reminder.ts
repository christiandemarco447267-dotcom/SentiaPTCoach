// Daily check-in reminder on this device (Dec 28, 2026): an optional push on market days at a chosen
// time after the close (ET). OFF by default; Settings → Daily check-in reminder. Needs a signed-in
// account (any plan) and a browser that can receive pushes (on iPhone: added to the Home Screen).
// The server keeps only the push subscription under the chosen time (worker/src/checkin-reminder.ts).
import { apiUrl } from "./api-config";
import { isReminderSlot, readLocalReminder, REMINDER_REFRESH_MS, REMINDER_STORAGE_KEY, type LocalReminder, type ReminderSlot } from "./check-in";
import { requestNotificationPermission } from "./notify";
import { backgroundPushConfigured, ensurePushSubscription } from "./push";
import { currentToken } from "./sentia-accounts";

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
}

async function post(path: string, body: unknown, auth: boolean): Promise<void> {
  const token = auth ? currentToken() : null;
  const res = await fetch(apiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    credentials: "omit",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000), // Dec 29, 2026: never leave the reminder switch waiting forever
  });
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
  const sub = await ensurePushSubscription();
  const prev = localReminder()?.slot;
  await post("/push/reminder", { subscription: sub.toJSON(), slot, ...(prev && prev !== slot ? { prev } : {}) }, true);
  writeLocal({ slot, syncedAt: Date.now() });
}

/** Turn it off on this device (keeps the browser subscription if background alerts use it). */
export async function disableReminder(): Promise<void> {
  const current = localReminder();
  writeLocal(null);
  if (!backgroundPushConfigured()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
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
