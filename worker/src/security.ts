// Account security (Dec 30, 2026): signed-in devices, new-device sign-in alerts, optional 2-step
// sign-in for password sign-ins (emailed 6-digit code + one-time recovery codes), trusted devices.
//
// Storage (all in SENTIA_KV, no Durable Object, no migration):
//   acct:sec:<uid>             → SecRecord JSON (no TTL; deleted with the account). Small by design:
//                                ≤ 30 sessions, ≤ 20 devices, ≤ 10 trusted devices, ≤ 10 recovery hashes.
//   acct:2fa:<sha(ticket)>     → Ticket JSON (10-minute TTL): a password sign-in waiting for its code.
//   acct:secure:<sha(token)>   → uid (7-day TTL): the "Wasn't you? Secure your account" link in an alert.
//   (codes themselves: email-verify.ts challenge purpose "signin", 10-minute expiry, 5 tries)
//
// What is stored about a device: a salted hash of a random id the app keeps in localStorage, a coarse
// label from the User-Agent ("Safari on iPhone"), and an approximate place from Cloudflare's request
// data (city + country only). No IP address, no precise location.

import { bytesEqual, randomToken, sha256Hex, toB64url, type UserRecord } from "./auth";
import { escapeHtml, SUPPORT_EMAIL, type OutgoingEmail } from "./mailer";

export type SignInMethod = "password" | "password+code" | "password+recovery" | "passkey" | "google" | "apple" | "email-code" | "refresh";

export type SecSession = { sid: string; kh: string; dh: string; label: string; place?: string; createdAt: number; lastActive: number; exp: number; method: SignInMethod };
export type SecDevice = { dh: string; label: string; firstSeen: number; lastSeen: number };
export type SecRecord = {
  v: 1;
  devices: SecDevice[];
  sessions: SecSession[];
  /** true = the user turned new-sign-in emails off (default on). */
  alertsOff?: boolean;
  /** Times (ms) alert emails went out in the last 24 h (rate limit). */
  alertTimes?: number[];
  twoStep?: { since: number };
  recovery?: { salt: string; hashes: string[]; createdAt: number };
  trusted?: { dh: string; exp: number }[];
};

export const MAX_SESSIONS = 30;
export const MAX_DEVICES = 20;
export const MAX_TRUSTED = 10;
export const TRUST_DAYS = 30;
export const TRUST_MS = TRUST_DAYS * 24 * 3600 * 1000;
export const TICKET_TTL_S = 10 * 60;
export const SIGNIN_CODE_TTL_S = 10 * 60;
export const MAX_TICKET_TRIES = 5;
export const RECOVERY_CODE_COUNT = 10;
export const ALERTS_PER_DAY = 5;
export const ALERT_GAP_MS = 60_000;
export const SECURE_LINK_TTL_S = 7 * 24 * 3600;
/** lastActive is written at most this often per session (keeps KV writes low). */
export const TOUCH_EVERY_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;

const secKey = (uid: string) => `acct:sec:${uid}`;
export const sessKvKey = (kh: string) => `acct:sess:${kh}`;
const ticketKey = async (ticket: string) => `acct:2fa:${await sha256Hex(ticket)}`;
const secureKey = async (token: string) => `acct:secure:${await sha256Hex(token)}`;

export const emptySec = (): SecRecord => ({ v: 1, devices: [], sessions: [] });

export async function readSec(kv: KVNamespace, uid: string): Promise<SecRecord> {
  const raw = await kv.get(secKey(uid));
  if (!raw) return emptySec();
  try {
    const rec = JSON.parse(raw) as Partial<SecRecord>;
    return { ...rec, v: 1, devices: Array.isArray(rec.devices) ? rec.devices : [], sessions: Array.isArray(rec.sessions) ? rec.sessions : [] };
  } catch {
    return emptySec();
  }
}

export async function writeSec(kv: KVNamespace, uid: string, rec: SecRecord): Promise<void> {
  await kv.put(secKey(uid), JSON.stringify(rec));
}

export async function deleteSec(kv: KVNamespace, uid: string): Promise<void> {
  const rec = await readSec(kv, uid);
  for (const s of rec.sessions) await kv.delete(sessKvKey(s.kh));
  await kv.delete(secKey(uid));
}

/** Drop expired / revoked sessions, expired trust, old alert times; keep the newest devices. */
export function pruneSec(rec: SecRecord, now: number, validAfter = 0): SecRecord {
  rec.sessions = rec.sessions.filter((s) => s.exp > now && s.createdAt >= validAfter);
  if (rec.trusted) rec.trusted = rec.trusted.filter((t) => t.exp > now);
  if (rec.alertTimes) rec.alertTimes = rec.alertTimes.filter((t) => now - t < DAY_MS);
  rec.devices = [...rec.devices].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_DEVICES);
  return rec;
}

// ---- device identity -----------------------------------------------------------------------

export function validDeviceId(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw);
}

/** Coarse device label from the User-Agent: browser + platform only ("Safari on iPhone"). */
export function deviceLabel(ua: string | null): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
      ? "iPad"
      : /Android/.test(s)
        ? "Android"
        : /CrOS/.test(s)
          ? "Chromebook"
          : /Macintosh|Mac OS X/.test(s)
            ? "Mac"
            : /Windows/.test(s)
              ? "Windows"
              : /Linux/.test(s)
                ? "Linux"
                : "";
  const browser = /Edg(A|iOS)?\//.test(s)
    ? "Edge"
    : /Firefox\/|FxiOS\//.test(s)
      ? "Firefox"
      : /OPR\//.test(s)
        ? "Opera"
        : /SamsungBrowser\//.test(s)
          ? "Samsung Internet"
          : /Chrome\/|CriOS\//.test(s)
            ? "Chrome"
            : /Safari\//.test(s) || /AppleWebKit/.test(s)
              ? "Safari"
              : "";
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || "Unknown device";
}

const clean = (v: unknown, max = 40) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, max) : "");

/** Approximate place from Cloudflare's request data: city + country code only. Empty when unknown. */
export function approxPlace(request: Request): string {
  const cf = (request as unknown as { cf?: { city?: unknown; country?: unknown } }).cf;
  if (!cf) return "";
  return [clean(cf.city), clean(cf.country, 2)].filter(Boolean).join(", ");
}

/** Per-account device hash: the same browser gets a different hash on each account. */
export async function deviceHash(uid: string, deviceId: unknown, ua: string | null): Promise<string> {
  const seed = validDeviceId(deviceId) ? `dev:${uid}:${deviceId}` : `ua:${uid}:${deviceLabel(ua)}`;
  return (await sha256Hex(seed)).slice(0, 32);
}

export function isTrusted(rec: SecRecord, dh: string, now: number): boolean {
  return Boolean(rec.trusted?.some((t) => t.dh === dh && t.exp > now));
}

export function trustDevice(rec: SecRecord, dh: string, now: number): void {
  const rest = (rec.trusted ?? []).filter((t) => t.dh !== dh && t.exp > now);
  rec.trusted = [...rest, { dh, exp: now + TRUST_MS }].slice(-MAX_TRUSTED);
}

// ---- sessions ---------------------------------------------------------------------------------

export type SignInContext = { request: Request; deviceId: unknown; method: SignInMethod };

/**
 * Record a new session for the device list and decide whether this is a new device.
 * Returns whether an alert should be sent (caller sends it, so tests can see the email).
 */
export async function recordSession(
  kv: KVNamespace,
  user: UserRecord,
  token: string,
  expiresAt: number,
  ctx: SignInContext,
  now: number,
): Promise<{ rec: SecRecord; newDevice: boolean; alert: boolean; dh: string; label: string; place: string }> {
  const rec = pruneSec(await readSec(kv, user.id), now, user.sessionsValidAfter ?? 0);
  const ua = ctx.request.headers.get("User-Agent");
  const dh = await deviceHash(user.id, ctx.deviceId, ua);
  const label = deviceLabel(ua);
  const place = approxPlace(ctx.request);
  const known = rec.devices.find((d) => d.dh === dh);
  // The very first device we ever record (a new account, or the first sign-in since this feature)
  // is not "new": there is nothing to compare it with, and alerting would only add noise.
  const firstEver = rec.devices.length === 0;
  if (known) {
    known.lastSeen = now;
    known.label = label;
  } else {
    rec.devices.unshift({ dh, label, firstSeen: now, lastSeen: now });
  }
  rec.sessions.push({ sid: randomToken(9), kh: await sha256Hex(token), dh, label, ...(place ? { place } : {}), createdAt: now, lastActive: now, exp: expiresAt, method: ctx.method });
  // Over the cap: the oldest sessions are signed out (their KV records deleted).
  while (rec.sessions.length > MAX_SESSIONS) {
    const old = rec.sessions.shift();
    if (old) await kv.delete(sessKvKey(old.kh));
  }
  pruneSec(rec, now, user.sessionsValidAfter ?? 0);
  const newDevice = !known && !firstEver;
  let alert = false;
  if (newDevice && !rec.alertsOff && ctx.method !== "refresh") {
    const times = rec.alertTimes ?? [];
    const last = times.length ? Math.max(...times) : 0;
    if (times.length < ALERTS_PER_DAY && now - last >= ALERT_GAP_MS) {
      alert = true;
      rec.alertTimes = [...times, now];
    }
  }
  await writeSec(kv, user.id, rec);
  return { rec, newDevice, alert, dh, label, place };
}

/** /auth/me: index a session made before this feature, and refresh lastActive at most hourly. */
export async function touchSession(kv: KVNamespace, user: UserRecord, token: string, session: { exp: number; createdAt: number }, request: Request, now: number): Promise<void> {
  const rec = await readSec(kv, user.id);
  const kh = await sha256Hex(token);
  const entry = rec.sessions.find((s) => s.kh === kh);
  if (entry) {
    if (now - entry.lastActive < TOUCH_EVERY_MS) return;
    entry.lastActive = now;
    const place = approxPlace(request);
    if (place) entry.place = place;
  } else {
    const ua = request.headers.get("User-Agent");
    const place = approxPlace(request);
    rec.sessions.push({ sid: randomToken(9), kh, dh: await deviceHash(user.id, null, ua), label: deviceLabel(ua), ...(place ? { place } : {}), createdAt: session.createdAt, lastActive: now, exp: session.exp, method: "password" });
  }
  pruneSec(rec, now, user.sessionsValidAfter ?? 0);
  await writeSec(kv, user.id, rec);
}

export type PublicSession = { id: string; label: string; place?: string; createdAt: string; lastActive: string; current: boolean; method: SignInMethod };

export async function listSessions(kv: KVNamespace, user: UserRecord, token: string, now: number): Promise<PublicSession[]> {
  const rec = pruneSec(await readSec(kv, user.id), now, user.sessionsValidAfter ?? 0);
  const kh = await sha256Hex(token);
  return rec.sessions
    .map((s) => ({
      id: s.sid,
      label: s.label,
      ...(s.place ? { place: s.place } : {}),
      createdAt: new Date(s.createdAt).toISOString(),
      lastActive: new Date(s.lastActive).toISOString(),
      current: s.kh === kh,
      method: s.method,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActive.localeCompare(a.lastActive));
}

/** Sign out one other session. "current" = refuse (use Sign out). */
export async function revokeSession(kv: KVNamespace, user: UserRecord, token: string, sid: unknown): Promise<"ok" | "missing" | "current"> {
  if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{6,20}$/.test(sid)) return "missing";
  const rec = await readSec(kv, user.id);
  const target = rec.sessions.find((s) => s.sid === sid);
  if (!target) return "missing";
  if (target.kh === (await sha256Hex(token))) return "current";
  await kv.delete(sessKvKey(target.kh));
  rec.sessions = rec.sessions.filter((s) => s.sid !== sid);
  await writeSec(kv, user.id, rec);
  return "ok";
}

export async function forgetSession(kv: KVNamespace, uid: string, token: string): Promise<void> {
  const rec = await readSec(kv, uid);
  const kh = await sha256Hex(token);
  const before = rec.sessions.length;
  rec.sessions = rec.sessions.filter((s) => s.kh !== kh);
  if (rec.sessions.length !== before) await writeSec(kv, uid, rec);
}

// ---- 2-step tickets ---------------------------------------------------------------------------

export type Ticket = { uid: string; remember: boolean; deviceId?: string; exp: number; tries: number };

export async function createTicket(kv: KVNamespace, t: Omit<Ticket, "exp" | "tries">, now: number): Promise<string> {
  const ticket = randomToken(32);
  const value: Ticket = { ...t, exp: now + TICKET_TTL_S * 1000, tries: 0 };
  await kv.put(await ticketKey(ticket), JSON.stringify(value), { expirationTtl: TICKET_TTL_S });
  return ticket;
}

export async function readTicket(kv: KVNamespace, ticket: unknown, now: number): Promise<Ticket | null> {
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(ticket)) return null;
  const raw = await kv.get(await ticketKey(ticket));
  if (!raw) return null;
  try {
    const t = JSON.parse(raw) as Ticket;
    return t.exp > now && t.tries < MAX_TICKET_TRIES ? t : null;
  } catch {
    return null;
  }
}

export async function saveTicket(kv: KVNamespace, ticket: string, t: Ticket, now: number): Promise<void> {
  await kv.put(await ticketKey(ticket), JSON.stringify(t), { expirationTtl: Math.max(60, Math.ceil((t.exp - now) / 1000)) });
}

export async function dropTicket(kv: KVNamespace, ticket: string): Promise<void> {
  await kv.delete(await ticketKey(ticket));
}

// ---- recovery codes ---------------------------------------------------------------------------

const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i

function recoveryCode(): string {
  const out: string[] = [];
  const buf = new Uint8Array(1);
  while (out.length < 8) {
    crypto.getRandomValues(buf);
    const n = buf[0] as number;
    if (n < 248) out.push(RECOVERY_ALPHABET[n % 31] as string); // 248 = 8 × 31, unbiased
  }
  return `${out.slice(0, 4).join("")}-${out.slice(4).join("")}`;
}

export function normalizeRecovery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.toLowerCase().replace(/[\s-]/g, "");
  return /^[a-z2-9]{8}$/.test(v) ? v : null;
}

/** Make 10 new codes (shown once) and store only their salted hashes. Replaces any old set. */
export async function newRecoveryCodes(rec: SecRecord, now: number): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCode);
  const salt = toB64url(crypto.getRandomValues(new Uint8Array(16)));
  const hashes = await Promise.all(codes.map((c) => sha256Hex(`${salt}:${c.replace("-", "")}`)));
  rec.recovery = { salt, hashes, createdAt: now };
  return codes;
}

/** Use one recovery code: compares against every stored hash (no early exit) and removes the match. */
export async function spendRecoveryCode(rec: SecRecord, raw: unknown): Promise<boolean> {
  const code = normalizeRecovery(raw);
  if (!code || !rec.recovery?.hashes.length) return false;
  const given = new TextEncoder().encode(await sha256Hex(`${rec.recovery.salt}:${code}`));
  let match = -1;
  rec.recovery.hashes.forEach((h, i) => {
    if (bytesEqual(given, new TextEncoder().encode(h)) && match < 0) match = i;
  });
  if (match < 0) return false;
  rec.recovery.hashes.splice(match, 1);
  return true;
}

export const recoveryLeft = (rec: SecRecord) => rec.recovery?.hashes.length ?? 0;

// ---- "Wasn't you?" link -------------------------------------------------------------------------

export async function issueSecureLink(kv: KVNamespace, uid: string): Promise<string> {
  const token = randomToken(32);
  await kv.put(await secureKey(token), uid, { expirationTtl: SECURE_LINK_TTL_S });
  return token;
}

/** Use the link (single use). Returns the account id or null. */
export async function takeSecureLink(kv: KVNamespace, token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
  const key = await secureKey(token);
  const uid = await kv.get(key);
  if (!uid) return null;
  await kv.delete(key);
  return uid;
}

// ---- audit (no PII: a short hash of the account id, never the email, IP or place) ---------------

export async function audit(event: string, uid: string, extra: Record<string, string | number | boolean> = {}): Promise<void> {
  try {
    console.log(JSON.stringify({ audit: event, u: (await sha256Hex(`audit:${uid}`)).slice(0, 12), ...extra }));
  } catch {
    // logging never breaks a request
  }
}

// ---- emails -------------------------------------------------------------------------------------

export function formatEt(now: number): string {
  try {
    return `${new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }).format(new Date(now))} ET`;
  } catch {
    return new Date(now).toISOString();
  }
}

function shell(heading: string, bodyHtml: string, footer: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(heading)}</title></head>
<body style="margin:0;padding:0;background:#f4f2fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f1b2e;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2fb;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px;overflow:hidden;">
        <tr><td style="background:#7c3aed;padding:18px 24px;color:#ffffff;font-size:20px;font-weight:700;">Sentia</td></tr>
        <tr><td style="padding:28px 24px 8px;">
          <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#1f1b2e;">${escapeHtml(heading)}</h1>
${bodyHtml}
        </td></tr>
        <tr><td style="padding:16px 24px 24px;border-top:1px solid #ece9f5;font-size:13px;line-height:1.5;color:#6b6480;">${escapeHtml(footer)}<br>Questions? Reply to this email or write to <a href="mailto:${SUPPORT_EMAIL}" style="color:#7c3aed;">${SUPPORT_EMAIL}</a>.<br>Sentia is a paper-trading practice app. No real money.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

const p = (text: string) => `          <p style="margin:0 0 14px;font-size:16px;line-height:1.5;color:#3b3550;">${escapeHtml(text)}</p>`;

export function newSignInEmail(to: string, input: { label: string; place: string; when: string; secureLink: string; settingsLink: string }): OutgoingEmail {
  const rows: [string, string][] = [
    ["Device", input.label],
    ["Approximate place", input.place || "Unknown"],
    ["Time", input.when],
  ];
  const table = `          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 20px;font-size:15px;line-height:1.5;">${rows
    .map(([k, v]) => `<tr><td style="padding:2px 14px 2px 0;color:#6b6480;">${escapeHtml(k)}</td><td style="padding:2px 0;color:#1f1b2e;font-weight:600;">${escapeHtml(v)}</td></tr>`)
    .join("")}</table>`;
  const link = escapeHtml(input.secureLink);
  const html = shell(
    "New sign-in to Sentia",
    [
      p("Your Sentia account was just signed in to from a device we haven't seen before."),
      table,
      p("If this was you, there's nothing to do."),
      `          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr><td style="border-radius:10px;background:#7c3aed;"><a href="${link}" style="display:inline-block;padding:13px 22px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">Wasn't you? Secure your account</a></td></tr></table>`,
      `          <p style="margin:0 0 14px;font-size:14px;line-height:1.5;color:#3b3550;">That button signs your account out everywhere and emails you a link to choose a new password. It works once, for 7 days.</p>`,
      `          <p style="margin:0 0 20px;font-size:13px;line-height:1.5;color:#6b6480;">The place is estimated from the network and can be off by a lot (VPNs and mobile networks often show another city). Manage these emails in <a href="${escapeHtml(input.settingsLink)}" style="color:#7c3aed;">Settings → Security</a>.</p>`,
    ].join("\n"),
    "You're getting this because new-sign-in alerts are on for your account.",
  );
  const text = [
    "New sign-in to Sentia",
    "",
    "Your Sentia account was just signed in to from a device we haven't seen before.",
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    "If this was you, there's nothing to do.",
    "",
    `Wasn't you? Secure your account: ${input.secureLink}`,
    "(Signs your account out everywhere and emails you a link to choose a new password. Works once, for 7 days.)",
    "",
    "The place is estimated from the network and can be off by a lot.",
    `Turn these emails off in Settings → Security: ${input.settingsLink}`,
    "",
    `Questions? Write to ${SUPPORT_EMAIL}.`,
  ].join("\n");
  return { to, subject: "New sign-in to Sentia", html, text };
}

export function signInCodeEmail(to: string, code: string, label: string): OutgoingEmail {
  const c = escapeHtml(code);
  const html = shell(
    "Your sign-in code",
    [
      p(`Someone is signing in to your Sentia account with your password (${label}). Enter this code to finish.`),
      `          <p style="margin:0 0 6px;font-size:13px;color:#6b6480;">Your code</p>`,
      `          <p style="margin:0 0 20px;font-size:32px;font-weight:700;letter-spacing:8px;color:#7c3aed;font-family:'SFMono-Regular',Menlo,Consolas,monospace;">${c}</p>`,
      `          <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#3b3550;">The code works once and expires in 10 minutes. Never share it — Sentia will never ask you for it.</p>`,
    ].join("\n"),
    "Didn't try to sign in? Someone may know your password. Change it now with “Forgot password?” on the sign-in page.",
  );
  const text = [
    "Your sign-in code",
    "",
    `Someone is signing in to your Sentia account with your password (${label}). Enter this code to finish.`,
    "",
    `Your code: ${code}`,
    "",
    "The code works once and expires in 10 minutes. Never share it.",
    "",
    "Didn't try to sign in? Someone may know your password. Change it now with “Forgot password?” on the sign-in page.",
  ].join("\n");
  return { to, subject: `${code} is your Sentia sign-in code`, html, text };
}

/** "j•••@example.com" for the 2-step screen (the user typed it, but don't echo it in full). */
export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "your email";
  return `${email[0]}•••${email.slice(at)}`;
}
