// Account security on the client (Dec 30, 2026): device id, passkey nudge snooze, 2-step sign-in,
// signed-in devices, sign-in alerts. The worker side is worker/src/security.ts + security-routes.ts.
//
// The top half is framework-free and unit-tested; the bottom half talks to the API (12 s timeouts).

import { AccountError, accountApi, currentToken, type PublicAccount } from "./sentia-accounts";
export { deviceId, DEVICE_ID_KEY, isTwoStepNeeded, type TwoStepNeeded } from "./sentia-accounts";

export const API_TIMEOUT_MS = 12_000;
export const PASSKEY_SNOOZE_KEY = "sentia.passkey-snooze";
export const PASSKEY_SNOOZE_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;

type Store = Pick<Storage, "getItem" | "setItem">;

function local(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

// ---- passkey nudge ------------------------------------------------------------------------------

function readSnoozes(store: Store | null): Record<string, number> {
  try {
    const raw = store?.getItem(PASSKEY_SNOOZE_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    return v && typeof v === "object" ? (v as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** "Not now": don't ask this account on this device again for 30 days. */
export function snoozePasskeyNudge(uid: string, now = Date.now(), days = PASSKEY_SNOOZE_DAYS, store: Store | null = local()): void {
  try {
    const all = readSnoozes(store);
    all[uid] = now + days * DAY_MS;
    // Keep the 20 newest accounts so the entry can't grow without bound.
    const kept = Object.entries(all)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20);
    store?.setItem(PASSKEY_SNOOZE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // storage blocked: the nudge may show again next time
  }
}

/**
 * Show "Sign in faster next time — add a passkey" after a non-passkey sign-in when this device can
 * make one, the account has none on this device, and it isn't snoozed.
 */
export function passkeyNudgeDue(
  account: Pick<PublicAccount, "id" | "passkeys">,
  input: { supported: boolean; devicePasskeyId: string | null; now?: number; store?: Store | null },
): boolean {
  if (!input.supported) return false;
  const onThisDevice = Boolean(input.devicePasskeyId && account.passkeys.some((p) => p.id === input.devicePasskeyId));
  if (onThisDevice) return false;
  const until = readSnoozes(input.store === undefined ? local() : input.store)[account.id] ?? 0;
  return (input.now ?? Date.now()) >= until;
}

// ---- small helpers --------------------------------------------------------------------------------

/** Recovery code as typed: lower case, no spaces; dashes kept out of the count. */
export function cleanRecovery(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 9);
}

/** "2 minutes ago", "3 hours ago", "Dec 28" — for Last active. */
export function relativeTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 90) return "Active now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} day${d === 1 ? "" : "s"} ago`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

export type SecurityCheckup = { passkey: boolean; twoStep: boolean | null; alerts: boolean; done: number; total: number };

/** The "Security checkup" row: passkey ✓, 2-step ✓ (only for accounts with a password), alerts ✓. */
export function securityCheckup(account: Pick<PublicAccount, "passkeys" | "hasPassword">, s: Pick<SecuritySettings, "twoStep" | "alerts"> | null): SecurityCheckup {
  const passkey = account.passkeys.length > 0;
  const twoStep = account.hasPassword ? Boolean(s?.twoStep) : null;
  const alerts = Boolean(s?.alerts);
  const items = [passkey, alerts, ...(twoStep === null ? [] : [twoStep])];
  return { passkey, twoStep, alerts, done: items.filter(Boolean).length, total: items.length };
}

export function timeoutSignal(ms = API_TIMEOUT_MS): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, done: () => clearTimeout(t) };
}

/** accountApi with a 12 s limit and a plain message when it runs out. */
export async function securityApi<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown; token?: string | null } = {}): Promise<T> {
  const t = timeoutSignal();
  try {
    return await accountApi<T>(path, { ...init, token: init.token === undefined ? currentToken() : init.token, signal: t.signal });
  } catch (e) {
    if (t.signal.aborted) throw new AccountError("That took too long. Check your connection and try again.", 0);
    throw e;
  } finally {
    t.done();
  }
}

// ---- API ----------------------------------------------------------------------------------------

export type SecuritySettings = { alerts: boolean; twoStep: boolean; recoveryLeft: number; hasPassword: boolean; canTwoStep: boolean };
export type DeviceSession = { id: string; label: string; place?: string; createdAt: string; lastActive: string; current: boolean; method: string };
export const getSecurity = () => securityApi<SecuritySettings>("/auth/security");
export const setSignInAlerts = (on: boolean) => securityApi<{ alerts: boolean }>("/auth/security/alerts", { body: { on } });
export const enableTwoStep = (password: string) => securityApi<{ recoveryCodes: string[] }>("/auth/2fa/enable", { body: { password } });
export const disableTwoStep = (password: string) => securityApi<{ twoStep: false }>("/auth/2fa/disable", { body: { password } });
export const newRecoveryCodes = (password: string) => securityApi<{ recoveryCodes: string[] }>("/auth/2fa/recovery", { body: { password } });
export const listDeviceSessions = () => securityApi<{ sessions: DeviceSession[] }>("/auth/sessions").then((r) => r.sessions);
export const signOutDevice = (id: string) => securityApi<{ sessions: DeviceSession[] }>("/auth/sessions/revoke", { body: { id } }).then((r) => r.sessions);
export const renamePasskeyApi = (id: string, name: string) => securityApi<{ account: PublicAccount }>("/auth/passkey/rename", { body: { id, name } }).then((r) => r.account);
export const secureAccount = (token: string, linkBase?: string) => securityApi<{ ok: true; emailSent: boolean; email: string }>("/auth/secure", { body: { token, linkBase }, token: null });
export const resendTwoStep = (ticket: string) => securityApi<{ resendAfter: number }>("/auth/2fa/resend", { body: { ticket }, token: null });
