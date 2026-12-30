// Optional background price alerts through Web Push.
// The public key is built in; NEXT_PUBLIC_VAPID_PUBLIC_KEY overrides it.
// Delivery also needs the Worker deployed with the matching private key and its 15-minute cron.
// See worker/README.md → "Background price alerts". Without that, alerts are checked while Sentia is open.
// Only active alerts (id, ticker, direction, price) are sent to the server.
import { apiConfigured, apiUrl } from "./api-config";
import { currentToken } from "./sentia-accounts";
import { readLocalReminder } from "./check-in";
import type { PriceAlert } from "./types";
import { LIMITS } from "./validation";

// Public by design (it identifies the server to push services); the private half lives only in the Worker.
const DEFAULT_VAPID_PUBLIC_KEY = "BPvDAqkd7yxn_Y6G3dZeQwBDHnOsRH_CFGCMq8Ya5ljQgD6w0wP7S6e2wdRtEJ4jBKzpiRVLHMziqiOYfv8knsI";
export const VAPID_PUBLIC_KEY = ((process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").trim() || DEFAULT_VAPID_PUBLIC_KEY);

export type PushAlert = Pick<PriceAlert, "id" | "symbol" | "direction" | "price">;

export function backgroundPushConfigured(): boolean {
  return (
    apiConfigured() &&
    /^[A-Za-z0-9_-]{80,100}$/.test(VAPID_PUBLIC_KEY) &&
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

/** Base64url → bytes (for applicationServerKey). */
export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * The alerts worth sending: every active one (the account allows 100, and so does the server since
 * Dec 23, 2026; it used to keep only 50, so alerts past the 50th were never checked in the background).
 */
export const MAX_PUSH_ALERTS = LIMITS.maxAlerts;

export function pushPayloadAlerts(alerts: PriceAlert[]): PushAlert[] {
  return alerts
    .filter((a) => a.status === "active")
    .slice(0, MAX_PUSH_ALERTS)
    .map((a) => ({ id: a.id, symbol: a.symbol, direction: a.direction, price: a.price }));
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The offline service worker isn't running yet. Reload and try again.")), 5000)),
  ]);
  return reg;
}

const PUSH_TIMEOUT_MS = 12_000;

async function post(path: string, body: unknown) {
  // Background alerts are an Elite feature, so the server checks who's asking.
  const token = currentToken();
  // Never leave a switch waiting forever (Dec 29, 2026): give up after 12 s with a plain message.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PUSH_TIMEOUT_MS);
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
    throw new Error(ctrl.signal.aborted ? "That took too long. Check your connection and try again." : "Can't reach Sentia right now. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = `Background alerts server responded ${res.status}.`;
    try {
      msg = ((await res.json()) as { error?: string }).error ?? msg;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }
}

/** Set while background alerts are on (Dec 28, 2026): the subscription alone can also mean "only the check-in reminder". */
const BG_ALERTS_KEY = "sentia.bgAlerts.v1";
function localFlag(key: string, value?: boolean): boolean {
  try {
    if (value === true) localStorage.setItem(key, "1");
    else if (value === false) localStorage.removeItem(key);
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export async function pushSubscribed(): Promise<boolean> {
  if (!backgroundPushConfigured()) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return false;
    // Older devices turned alerts on before the flag existed: a subscription without the reminder is theirs.
    return localFlag(BG_ALERTS_KEY) || !readLocalReminder(localStorage);
  } catch {
    return false;
  }
}

/** This browser's push subscription, created if needed (shared by background alerts and the check-in reminder). */
export async function ensurePushSubscription(): Promise<PushSubscription> {
  if (!backgroundPushConfigured()) throw new Error("Notifications from the Sentia server aren't available in this browser.");
  const reg = await registration();
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing;
  return await Promise.race([
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(VAPID_PUBLIC_KEY) }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The push service didn't answer. Check your connection and try again.")), PUSH_TIMEOUT_MS)),
  ]);
}

export async function enableBackgroundPush(alerts: PriceAlert[]): Promise<void> {
  if (!backgroundPushConfigured()) throw new Error("Background alerts aren't set up on this build.");
  const sub = await ensurePushSubscription();
  await post("/push/subscribe", { subscription: sub.toJSON(), alerts: pushPayloadAlerts(alerts) });
  localFlag(BG_ALERTS_KEY, true);
}

export async function syncPushAlerts(alerts: PriceAlert[]): Promise<void> {
  if (!backgroundPushConfigured()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  // Only the check-in reminder uses this subscription: background alerts are off on this device.
  if (!localFlag(BG_ALERTS_KEY) && readLocalReminder(localStorage)) return;
  await post("/push/subscribe", { subscription: sub.toJSON(), alerts: pushPayloadAlerts(alerts) });
}

export async function disableBackgroundPush(): Promise<void> {
  localFlag(BG_ALERTS_KEY, false);
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => undefined);
  // The daily check-in reminder uses the same subscription: keep it while that's on.
  if (readLocalReminder(typeof localStorage === "undefined" ? null : localStorage)) return;
  await sub.unsubscribe();
}
