// Client for Sentia accounts served by the Cloudflare Worker (the Sentia API).
//
// Sessions are bearer tokens (the site is a static export on another origin, so no cookies):
//   - "Remember me" checked   → 30-day session, kept in localStorage (survives closing the browser)
//   - "Remember me" unchecked → 12-hour session, kept in sessionStorage only (gone when the tab closes)
//
// The top half of this file is framework-free and unit-tested; the bottom half talks to the API.

import { apiUrl } from "./api-config";
import { reportError } from "./error-report";
import { BASE_PATH } from "./asset";

export const SESSION_KEY = "sentia.session";

export type PublicAccount = {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  hasPassword: boolean;
  /** false only for an email sign-up that hasn't been confirmed (such accounts never get a session). */
  emailVerified?: boolean;
  providers: ("google" | "apple")[];
  passkeys: { id: string; name: string; createdAt: string; lastUsedAt?: string }[];
  /** Plan on the server (free / base / elite). Older servers don't send it (= free). */
  plan?: "free" | "base" | "elite";
  billing?: { plan?: string; status?: string; renewsAt?: string; cancelAtPeriodEnd?: boolean; hasBilling?: boolean; comp?: boolean };
};

export type StoredSession = { token: string; expiresAt: number; remember: boolean; account: PublicAccount };

/** Minimal Storage surface (localStorage / sessionStorage / a test double). */
export type SimpleStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type SessionStores = { local: SimpleStorage | null; session: SimpleStorage | null };

function parseSession(raw: string | null, now: number): StoredSession | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredSession;
    if (typeof s?.token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(s.token)) return null;
    if (typeof s.expiresAt !== "number" || s.expiresAt <= now) return null;
    if (!s.account || typeof s.account.id !== "string" || typeof s.account.email !== "string") return null;
    return s;
  } catch {
    return null;
  }
}

/** The saved session, if any and not expired. A tab-only session wins over a remembered one. */
export function readStoredSession(stores: SessionStores, now = Date.now()): StoredSession | null {
  for (const store of [stores.session, stores.local]) {
    if (!store) continue;
    try {
      const raw = store.getItem(SESSION_KEY);
      const s = parseSession(raw, now);
      if (s) return s;
      if (raw) store.removeItem(SESSION_KEY); // expired or corrupt
    } catch {
      // storage blocked
    }
  }
  return null;
}

/** Save the session where "Remember me" says, and make sure no copy is left in the other place. */
export function writeStoredSession(stores: SessionStores, s: StoredSession): void {
  const [keep, drop] = s.remember ? [stores.local, stores.session] : [stores.session, stores.local];
  try {
    drop?.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
  try {
    keep?.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    // Storage full/blocked: the session still works for this page view.
  }
}

export function clearStoredSession(stores: SessionStores): void {
  for (const store of [stores.local, stores.session]) {
    try {
      store?.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * What to call the device's built-in authenticator. Face ID and Touch ID can't be told apart
 * from the browser on iPhone/iPad, so Apple phones/tablets get both names.
 */
export function biometricLabel(env: { userAgent: string; platform?: string; maxTouchPoints?: number }): { name: string; signIn: string; turnOn: string; apple: boolean } {
  const ua = env.userAgent || "";
  const platform = env.platform || "";
  const iPadOS = /Macintosh/.test(ua) && (env.maxTouchPoints ?? 0) > 1;
  if (/iPhone|iPad|iPod/.test(ua) || iPadOS) return { name: "Face ID / Touch ID", signIn: "Sign in with Face ID / Touch ID", turnOn: "Turn on Face ID / Touch ID", apple: true };
  if (/Mac/.test(platform) || /Macintosh/.test(ua)) return { name: "Touch ID", signIn: "Sign in with Touch ID", turnOn: "Turn on Touch ID", apple: true };
  if (/Win/.test(platform) || /Windows/.test(ua)) return { name: "Windows Hello", signIn: "Sign in with Windows Hello", turnOn: "Turn on Windows Hello", apple: false };
  return { name: "passkey / fingerprint", signIn: "Use passkey / fingerprint", turnOn: "Turn on passkey / fingerprint sign-in", apple: false };
}

export type Strength = { score: 0 | 1 | 2 | 3 | 4; label: string };

/** A friendly strength hint (not a gate: the only hard rules are length and not-your-email). */
export function passwordStrength(pw: string): Strength {
  if (!pw) return { score: 0, label: "" };
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score += 1;
  else if (/\d|[^A-Za-z0-9]/.test(pw) && pw.length >= 10) score += 0.5;
  if (/^(.)\1+$/.test(pw) || /^(password|12345678|qwerty)/i.test(pw)) score = 0;
  const s = Math.max(0, Math.min(4, Math.floor(score))) as Strength["score"];
  return { score: s, label: ["Too weak", "Weak", "Fair", "Good", "Strong"][s] ?? "" };
}

/** Client-side check matching the Worker's rules, so most mistakes are caught before a request. */
export function passwordError(pw: string, email: string): string | null {
  if (pw.length < 8) return "Use at least 8 characters.";
  if (pw.length > 128) return "Use at most 128 characters.";
  if (email && pw.trim().toLowerCase() === email.trim().toLowerCase()) return "Your password can't be your email address.";
  if (/^(.)\1+$/.test(pw)) return "Pick a password that isn't one repeated character.";
  return null;
}

export function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

// ---- email verification (pure helpers) ---------------------------------------------------

/** "Check your email" state kept across reloads in this tab (and in localStorage so the link can find "Remember me"). */
export const VERIFY_PENDING_KEY = "sentia.verify-pending";
export type PendingVerification = { email: string; remember: boolean; resendAt: number };

/** Server answer for an account that still needs its email confirmed. */
export type VerificationNeeded = { needsVerification: true; email: string; emailSent: boolean; resendAfter: number; sendError?: string };

export function isVerificationNeeded(body: unknown): body is VerificationNeeded {
  const b = body as Record<string, unknown> | null;
  return Boolean(b && b.needsVerification === true && typeof b.email === "string");
}

/** Keep only the digits of a typed or pasted code, at most 6 ("123 456", "123-456" → "123456"). */
export function cleanCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 6);
}

/** Read the link token from a verify / reset URL (?token=… or #token=…). */
export function tokenFromLocation(search: string, hash = ""): string | null {
  for (const part of [search, hash.replace(/^#/, "?")]) {
    const t = new URLSearchParams(part).get("token");
    if (t && /^[A-Za-z0-9_-]{40,64}$/.test(t)) return t;
  }
  return null;
}

/** Seconds left before Resend can be pressed again (never negative). */
export function secondsUntil(at: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((at - now) / 1000));
}

export function readPendingVerification(stores: SessionStores, now = Date.now()): PendingVerification | null {
  for (const store of [stores.session, stores.local]) {
    try {
      const raw = store?.getItem(VERIFY_PENDING_KEY);
      if (!raw) continue;
      const p = JSON.parse(raw) as PendingVerification;
      if (typeof p?.email === "string" && looksLikeEmail(p.email) && typeof p.resendAt === "number") {
        // Forget it after a day: the code expired long ago and the address may be someone else's.
        if (now - p.resendAt < 24 * 3600 * 1000) return { email: p.email, remember: p.remember === true, resendAt: p.resendAt };
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function writePendingVerification(stores: SessionStores, p: PendingVerification): void {
  for (const store of [stores.session, stores.local]) {
    try {
      store?.setItem(VERIFY_PENDING_KEY, JSON.stringify(p));
    } catch {
      // ignore
    }
  }
}

export function clearPendingVerification(stores: SessionStores): void {
  for (const store of [stores.session, stores.local]) {
    try {
      store?.removeItem(VERIFY_PENDING_KEY);
    } catch {
      // ignore
    }
  }
}

// ---- API client ---------------------------------------------------------------------

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

/** A network failure (offline, DNS, CORS) rather than an answer from the server. */
export function isNetworkError(error: unknown): boolean {
  return error instanceof AccountError ? error.status === 0 : error instanceof TypeError;
}

export async function accountApi<T = Record<string, unknown>>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; rawBody?: Uint8Array; contentType?: string; token?: string | null; keepalive?: boolean; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  if (init.timeoutMs && !init.signal) {
    // Give up after timeoutMs with a plain message (a hung request never leaves a button stuck on "…").
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs);
    try {
      return await accountApi<T>(path, { ...init, timeoutMs: undefined, signal: controller.signal });
    } catch (e) {
      if (controller.signal.aborted) throw new AccountError("That took too long. Check your connection and try again.", 0);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  const headers: Record<string, string> = {};
  const hasBody = init.body !== undefined || init.rawBody !== undefined;
  if (hasBody) headers["Content-Type"] = init.rawBody !== undefined ? (init.contentType ?? "application/octet-stream") : "application/json";
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: init.method ?? (hasBody ? "POST" : "GET"),
      headers,
      body: init.rawBody !== undefined ? (init.rawBody as BodyInit) : init.body === undefined ? undefined : JSON.stringify(init.body),
      keepalive: init.keepalive,
      signal: init.signal,
      cache: "no-store",
      credentials: "omit",
    });
  } catch {
    throw new AccountError("Can't reach Sentia right now. Check your connection and try again.", 0);
  }
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!res.ok) {
    // F25: a server-side failure on the account / billing API (a cloud refresh or save that didn't happen)
    // is reported like an app error, so support has a record of why an update was missed. Path only, no data.
    if (res.status >= 500 && !body?.billingPending) reportError("error", new Error(`Sentia API ${path.split("?")[0]} failed (${res.status})`));
    const message = typeof body?.error === "string" ? body.error : res.status === 429 ? "Too many attempts. Please wait a minute." : "Something went wrong. Please try again.";
    throw new AccountError(message, res.status, body);
  }
  return (body ?? {}) as T;
}

// ---- session store (module singleton, read with useSyncExternalStore) ----------------------

export type SessionSnapshot = { status: "loading" | "ready"; session: StoredSession | null };

let snapshot: SessionSnapshot = { status: "loading", session: null };
const listeners = new Set<() => void>();
let started = false;

function browserStores(): SessionStores {
  const safe = <T,>(get: () => T): T | null => {
    try {
      return get();
    } catch {
      return null;
    }
  };
  if (typeof window === "undefined") return { local: null, session: null };
  return { local: safe(() => window.localStorage), session: safe(() => window.sessionStorage) };
}

function set(next: SessionSnapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const getSessionSnapshot = () => snapshot;
const SERVER_SNAPSHOT: SessionSnapshot = { status: "loading", session: null };
export const getServerSessionSnapshot = () => SERVER_SNAPSHOT;

export function currentToken(): string | null {
  return snapshot.session?.token ?? null;
}

/** Called once on mount: restore the saved session, then confirm it with the server. */
export function startSentiaSession(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const saved = readStoredSession(browserStores());
  set({ status: "ready", session: saved });
  if (!saved) return;
  markKnownAccount(browserStores().local);
  void accountApi<{ account: PublicAccount }>("/auth/me", { token: saved.token })
    .then(({ account }) => {
      if (snapshot.session?.token !== saved.token) return;
      const next = { ...saved, account };
      writeStoredSession(browserStores(), next);
      set({ status: "ready", session: next });
    })
    .catch((error: unknown) => {
      // Offline: keep the saved session so the account's unsaved changes can still sync later.
      if (error instanceof AccountError && error.status === 401 && snapshot.session?.token === saved.token) {
        clearStoredSession(browserStores());
        set({ status: "ready", session: null });
      }
    });
  // Another tab signed in or out (remembered sessions only; tab sessions are per tab by design).
  window.addEventListener("storage", (event) => {
    if (event.key !== SESSION_KEY) return;
    const now = readStoredSession(browserStores());
    if (now?.token !== snapshot.session?.token) set({ status: "ready", session: now });
  });
}

type SessionResponse = { token: string; expiresAt: number; remember: boolean; account: PublicAccount; recoveryLeft?: number };

/** Sign-ins wait at most this long before saying so (Dec 30, 2026). */
export const SIGN_IN_TIMEOUT_MS = 12_000;
export const DEVICE_ID_KEY = "sentia.device-id";

/**
 * A random id for this browser (kept in localStorage). The server stores only a per-account hash of
 * it, to tell a device you've used before from a new one (sign-in alerts, trusted devices).
 */
export function deviceId(store: Pick<Storage, "getItem" | "setItem"> | null = deviceLocal()): string | undefined {
  try {
    if (!store) return undefined;
    const have = store.getItem(DEVICE_ID_KEY);
    if (have && /^[A-Za-z0-9_-]{16,64}$/.test(have)) return have;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    const id = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    store.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return undefined;
  }
}

/** Password was right and 2-step sign-in is on: enter the emailed code (or a recovery code). */
export type TwoStepNeeded = { needsTwoStep: true; ticket: string; email: string; emailSent: boolean; resendAfter: number; recoveryAvailable: boolean; sendError?: string; remember: boolean };

export function isTwoStepNeeded(body: unknown): body is TwoStepNeeded {
  const b = body as Partial<TwoStepNeeded> | null;
  return Boolean(b && b.needsTwoStep === true && typeof b.ticket === "string");
}

/**
 * Set once this device has signed in to a Sentia account. While signed out, such a device is asked
 * to sign in (with demo mode one tap away) instead of silently opening a fresh demo that looks
 * like the account was wiped and asks for setup again.
 */
export const KNOWN_ACCOUNT_KEY = "sentia.knownAccount";

export function markKnownAccount(store: Pick<Storage, "setItem"> | null): void {
  try {
    store?.setItem(KNOWN_ACCOUNT_KEY, "1");
  } catch {
    // storage blocked: the device just won't get the sign-in prompt
  }
}

export function hasKnownAccount(store: Pick<Storage, "getItem" | "key" | "length"> | null = deviceLocal()): boolean {
  try {
    if (!store) return false;
    if (store.getItem(KNOWN_ACCOUNT_KEY) === "1") return true;
    // Devices that signed in before this marker existed: a passkey made or offered here.
    if (store.getItem("sentia.passkey-offered")) return true;
    for (let i = 0; i < store.length; i += 1) {
      if (store.key(i)?.startsWith("sentia.passkey-device.")) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function deviceLocal(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function forgetKnownAccount(store: Pick<Storage, "removeItem"> | null = deviceLocal()): void {
  try {
    store?.removeItem(KNOWN_ACCOUNT_KEY);
  } catch {
    // ignore
  }
}

function adopt(res: SessionResponse): PublicAccount {
  const session: StoredSession = { token: res.token, expiresAt: res.expiresAt, remember: res.remember, account: res.account };
  writeStoredSession(browserStores(), session);
  markKnownAccount(browserStores().local);
  set({ status: "ready", session });
  return res.account;
}

/** This site's own address (origin + base path), so email buttons come back here (github.io or sentiacoach.com). */
export function linkBase(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const { protocol, origin } = window.location;
  return protocol === "https:" || protocol === "http:" ? `${origin}${BASE_PATH}` : undefined;
}

function rememberPending(v: VerificationNeeded, remember: boolean): VerificationNeeded {
  const wait = v.resendAfter > 0 ? v.resendAfter : 0;
  writePendingVerification(browserStores(), { email: v.email, remember, resendAt: Date.now() + wait * 1000 });
  return v;
}

export function pendingVerification(): PendingVerification | null {
  return readPendingVerification(browserStores());
}

export function forgetPendingVerification(): void {
  clearPendingVerification(browserStores());
}

/** Create the account. It always needs its email confirmed first, so this returns the "check your email" state (no session). */
export async function signUpWithPassword(input: { email: string; password: string; name: string; remember: boolean }): Promise<VerificationNeeded> {
  const res = await accountApi<Record<string, unknown>>("/auth/signup", { body: { ...input, linkBase: linkBase() } });
  if (!isVerificationNeeded(res)) throw new AccountError("Something went wrong. Please try again.", 500, res);
  return rememberPending(res, input.remember);
}

/** Sign in, or (for an unconfirmed email) get the "check your email" state instead of a session. */
export async function signInWithPassword(input: { email: string; password: string; remember: boolean }): Promise<PublicAccount | VerificationNeeded | TwoStepNeeded> {
  try {
    const res = await accountApi<SessionResponse | TwoStepNeeded>("/auth/signin", { body: { ...input, linkBase: linkBase(), device: deviceId() }, timeoutMs: SIGN_IN_TIMEOUT_MS });
    if (isTwoStepNeeded(res)) return { ...res, remember: input.remember };
    return adopt(res as SessionResponse);
  } catch (error) {
    if (error instanceof AccountError && error.status === 403 && isVerificationNeeded(error.body)) return rememberPending(error.body, input.remember);
    throw error;
  }
}

/** Confirm the email with the 6-digit code or the link token; signs in on success. */
export async function verifyEmail(input: { email: string; code: string; remember: boolean } | { token: string; remember: boolean }): Promise<PublicAccount> {
  const account = adopt(await accountApi<SessionResponse>("/auth/verify", { body: { ...input, device: deviceId() }, timeoutMs: SIGN_IN_TIMEOUT_MS }));
  forgetPendingVerification();
  return account;
}

/** Send a new verification email. Resolves with when Resend may be pressed again (ms timestamp). */
export async function resendVerification(email: string, remember: boolean): Promise<number> {
  try {
    const res = await accountApi<{ resendAfter?: number }>("/auth/verify/resend", { body: { email, linkBase: linkBase() } });
    const at = Date.now() + (res.resendAfter ?? 60) * 1000;
    writePendingVerification(browserStores(), { email, remember, resendAt: at });
    return at;
  } catch (error) {
    if (error instanceof AccountError && error.status === 429 && typeof error.body?.retryAfter === "number") {
      writePendingVerification(browserStores(), { email, remember, resendAt: Date.now() + error.body.retryAfter * 1000 });
    }
    throw error;
  }
}

/** Ask for a password-reset email (the answer is the same whether or not the account exists). */
export async function requestPasswordReset(email: string): Promise<number> {
  const res = await accountApi<{ resendAfter?: number }>("/auth/password/forgot", { body: { email, linkBase: linkBase() } });
  return Date.now() + (res.resendAfter ?? 60) * 1000;
}

export async function checkResetLink(token: string): Promise<boolean> {
  const res = await accountApi<{ valid?: boolean }>("/auth/password/check", { body: { token } });
  return res.valid === true;
}

/** Set a new password with the emailed link token or code. Every other session ends. Returns the account email. */
export async function resetPassword(input: { token: string; password: string } | { email: string; code: string; password: string }): Promise<string> {
  const res = await accountApi<{ email?: string }>("/auth/password/reset", { body: input });
  return res.email ?? ("email" in input ? input.email : "");
}

export function updateAccount(account: PublicAccount): void {
  const s = snapshot.session;
  if (!s) return;
  const next = { ...s, account };
  writeStoredSession(browserStores(), next);
  set({ status: "ready", session: next });
}

/** End the session on the server (best effort) and forget it on this device. */
export async function endSentiaSession(): Promise<void> {
  const token = currentToken();
  clearStoredSession(browserStores());
  set({ status: "ready", session: null });
  if (token) await accountApi("/auth/signout", { method: "POST", body: {}, token }).catch(() => undefined);
}

/** Delete the account and its cloud save on the server. Accounts with a password must re-enter it. */
export async function deleteSentiaAccount(password: string): Promise<void> {
  await accountApi("/auth/delete", { body: { password }, token: currentToken() });
  clearStoredSession(browserStores());
  forgetKnownAccount();
  set({ status: "ready", session: null });
}

// ---- passkeys (Face ID / Touch ID / fingerprint / Windows Hello) ----------------------------

/** True when this browser can sign in with the device's built-in biometric authenticator. */
export async function platformPasskeyAvailable(): Promise<boolean> {
  if (typeof window === "undefined" || !window.isSecureContext) return false;
  if (process.env.NEXT_PUBLIC_APP_TARGET === "native") return false; // needs Associated Domains first (STORE_RELEASE.md)
  const PKC = window.PublicKeyCredential as (typeof PublicKeyCredential & { isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean> }) | undefined;
  if (!PKC?.isUserVerifyingPlatformAuthenticatorAvailable) return false;
  try {
    return await PKC.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export function currentBiometricLabel() {
  if (typeof navigator === "undefined") return biometricLabel({ userAgent: "" });
  return biometricLabel({ userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints });
}

/** The user cancelled the system prompt (not an error worth shouting about). */
export function isPasskeyCancel(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === "NotAllowedError" || name === "AbortError";
}

export async function signInWithPasskey(remember: boolean): Promise<PublicAccount> {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const { challengeId, options } = await accountApi<{ challengeId: string; options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>("/auth/passkey/login/options", { body: {} });
  const response = await startAuthentication({ optionsJSON: options });
  return adopt(await accountApi<SessionResponse>("/auth/passkey/login/verify", { body: { challengeId, response, remember, device: deviceId() }, timeoutMs: SIGN_IN_TIMEOUT_MS }));
}

export async function registerPasskey(name: string): Promise<PublicAccount> {
  const token = currentToken();
  const { startRegistration } = await import("@simplewebauthn/browser");
  const { challengeId, options } = await accountApi<{ challengeId: string; options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>("/auth/passkey/register/options", { body: {}, token });
  const response = await startRegistration({ optionsJSON: options });
  const { account } = await accountApi<{ account: PublicAccount }>("/auth/passkey/register/verify", { body: { challengeId, response, name }, token });
  updateAccount(account);
  try {
    localStorage.setItem(devicePasskeyKey(account.id), response.id);
  } catch {
    // ignore
  }
  return account;
}

/** Which of the account's passkeys was created on this device (so Settings can show an on/off switch). */
export const devicePasskeyKey = (uid: string) => `sentia.passkey-device.${uid}`;
export function devicePasskeyId(uid: string): string | null {
  try {
    return localStorage.getItem(devicePasskeyKey(uid));
  } catch {
    return null;
  }
}

export async function removePasskey(id: string): Promise<PublicAccount> {
  const { account } = await accountApi<{ account: PublicAccount }>("/auth/passkey/remove", { body: { id }, token: currentToken() });
  updateAccount(account);
  return account;
}

/** Remember on this device that we already offered Face ID / Touch ID to this account. */
export const PASSKEY_OFFER_KEY = "sentia.passkey-offered";
export function passkeyOffered(uid: string): boolean {
  try {
    return (localStorage.getItem(PASSKEY_OFFER_KEY) ?? "").split(",").includes(uid);
  } catch {
    return true;
  }
}
export function markPasskeyOffered(uid: string): void {
  try {
    const list = (localStorage.getItem(PASSKEY_OFFER_KEY) ?? "").split(",").filter(Boolean);
    if (!list.includes(uid)) localStorage.setItem(PASSKEY_OFFER_KEY, [...list.slice(-19), uid].join(","));
  } catch {
    // ignore
  }
}

// ---- Google / Apple ------------------------------------------------------------------------

export async function oauthNonce(): Promise<{ nonceId: string; nonce: string }> {
  return accountApi<{ nonceId: string; nonce: string }>("/auth/oauth/nonce", { body: {} });
}

export async function signInWithIdToken(input: { provider: "google" | "apple"; idToken: string; nonceId: string; remember: boolean; name?: string }): Promise<PublicAccount> {
  return adopt(await accountApi<SessionResponse>("/auth/oauth/verify", { body: { ...input, device: deviceId() }, timeoutMs: SIGN_IN_TIMEOUT_MS }));
}

/** An account created in the last 2 minutes by this Google/Apple sign-in counts as a new sign-up (usage stats). */
export function isNewAccount(account: Pick<PublicAccount, "createdAt">, now: number = Date.now()): boolean {
  const created = Date.parse(account.createdAt);
  return Number.isFinite(created) && now - created < 120_000;
}

// ---- 2-step sign-in + signed-in devices (Dec 30, 2026) ---------------------------------------

/** Finish a 2-step sign-in with the emailed code or a recovery code. */
export async function verifyTwoStep(input: { ticket: string; code?: string; recovery?: string; trust: boolean }): Promise<{ account: PublicAccount; recoveryLeft?: number }> {
  const res = await accountApi<SessionResponse>("/auth/2fa/verify", { body: { ...input, device: deviceId() }, timeoutMs: SIGN_IN_TIMEOUT_MS });
  return { account: adopt(res), ...(typeof res.recoveryLeft === "number" ? { recoveryLeft: res.recoveryLeft } : {}) };
}

/** Sign out every other device: the server ends all sessions and gives this device a fresh one. */
export async function signOutOtherDevices(): Promise<void> {
  const res = await accountApi<SessionResponse>("/auth/sessions/revoke-others", { body: { device: deviceId() }, token: currentToken(), timeoutMs: SIGN_IN_TIMEOUT_MS });
  adopt(res);
}
