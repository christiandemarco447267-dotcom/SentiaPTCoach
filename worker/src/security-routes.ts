// HTTP routes for account security (see security.ts for storage and rules).
//
//   POST /auth/2fa/verify          { ticket, code? | recovery?, trust?, device? }  → session like /auth/signin
//   POST /auth/2fa/resend          { ticket }                                       → { ok, resendAfter }
//   POST /auth/secure              { token, linkBase? }  ("Wasn't you?" link)       → { ok, emailSent }
//   GET  /auth/security            (Bearer)  → { alerts, twoStep, recoveryLeft, hasPassword, canTwoStep }
//   POST /auth/security/alerts     (Bearer) { on }
//   POST /auth/2fa/enable          (Bearer) { password }   → { ok, recoveryCodes }  (shown once)
//   POST /auth/2fa/disable         (Bearer) { password }
//   POST /auth/2fa/recovery        (Bearer) { password }   → { recoveryCodes } (old set stops working)
//   GET  /auth/sessions            (Bearer)  → { sessions: [{ id, label, place?, createdAt, lastActive, current, method }] }
//   POST /auth/sessions/revoke     (Bearer) { id }
//   POST /auth/sessions/revoke-others (Bearer) → new session for this device { token, expiresAt, remember, account }
//   POST /auth/passkey/rename      (Bearer) { id, name }
//
// Sign-ins elsewhere call issueSession (records the device, sends a new-device alert) and, for
// password sign-ins only, twoStepGate (passkeys already prove two factors; Google/Apple and email
// codes are their own proof).

import {
  clearFailedSignIns,
  createSession,
  failedSignIns,
  getUser,
  MAX_FAILED_SIGNINS,
  publicAccount,
  putUser,
  recordFailedSignIn,
  sha256Hex,
  verifyPassword,
  type SessionRecord,
  type UserRecord,
} from "./auth";
import { challengeLink, checkCode, issueChallenge, normalizeCode, resolveLinkBase, RESEND_INTERVAL_S, takeSendSlot, clearChallenge } from "./email-verify";
import { emailConfigured, passwordResetEmail, sendEmail } from "./mailer";
import { errorJson, json, readJson } from "./http";
import {
  audit,
  createTicket,
  deviceHash,
  deviceLabel,
  dropTicket,
  formatEt,
  isTrusted,
  issueSecureLink,
  listSessions,
  maskEmail,
  newRecoveryCodes,
  newSignInEmail,
  pruneSec,
  readSec,
  readTicket,
  recordSession,
  recoveryLeft,
  revokeSession,
  saveTicket,
  SIGNIN_CODE_TTL_S,
  signInCodeEmail,
  takeSecureLink,
  trustDevice,
  spendRecoveryCode,
  writeSec,
  type SignInMethod,
} from "./security";
import type { Env } from "./env";
import { LIMITS } from "./limits";

export type SecArgs = { request: Request; env: Env; kv: KVNamespace; cors: Record<string, string>; now: number; f: typeof fetch };

const noStore = (cors: Record<string, string>) => ({ ...cors, "Cache-Control": "no-store" });
/** 2-step sign-in emails: 1 per 60 s and 10 per day per address. */
export const SIGNIN_CODES_PER_DAY = 10;
const LOCKED = "Too many attempts. Please wait 15 minutes and try again.";
const TICKET_GONE = "This sign-in timed out. Please sign in again.";

/** Create the session, record the device, email a new-device alert when due. */
export async function issueSession(a: SecArgs, user: UserRecord, remember: boolean, method: SignInMethod, deviceId: unknown, status = 200, extra: Record<string, unknown> = {}): Promise<Response> {
  const session = await createSession(a.kv, user.id, remember, a.now);
  let alerted = false;
  try {
    const rec = await recordSession(a.kv, user, session.token, session.expiresAt, { request: a.request, deviceId, method }, a.now);
    if (rec.alert && emailConfigured(a.env) && !user.email.endsWith(".invalid")) {
      const base = resolveLinkBase(undefined, a.env);
      const token = await issueSecureLink(a.kv, user.id);
      alerted = await sendEmail(
        a.env,
        newSignInEmail(user.email, { label: rec.label, place: rec.place, when: formatEt(a.now), secureLink: `${base}/secure-account/?token=${encodeURIComponent(token)}`, settingsLink: `${base}/app/settings/#security` }),
        a.f,
      );
    }
    await audit("signin", user.id, { m: method, newDevice: rec.newDevice, alert: alerted });
  } catch {
    // The device list is a convenience: a KV hiccup never blocks a sign-in.
  }
  return json({ token: session.token, expiresAt: session.expiresAt, remember, account: publicAccount(user), ...extra }, status, noStore(a.cors));
}

/** Password sign-in with 2-step on and this device not trusted: email a code and return the ticket. */
export async function twoStepGate(a: SecArgs, user: UserRecord, remember: boolean, deviceId: unknown): Promise<Response | null> {
  const rec = await readSec(a.kv, user.id);
  if (!rec.twoStep || !user.password) return null;
  const dh = await deviceHash(user.id, deviceId, a.request.headers.get("User-Agent"));
  if (isTrusted(rec, dh, a.now)) return null;
  const ticket = await createTicket(a.kv, { uid: user.id, remember, ...(typeof deviceId === "string" && deviceId.length <= 64 ? { deviceId } : {}) }, a.now);
  const sent = await sendSignInCode(a, user);
  await audit("2fa_challenge", user.id, { sent: sent.ok });
  return json(
    { needsTwoStep: true, ticket, email: maskEmail(user.email), emailSent: sent.ok, resendAfter: sent.retryAfter, recoveryAvailable: recoveryLeft(rec) > 0, ...(sent.error ? { sendError: sent.error } : {}) },
    200,
    noStore(a.cors),
  );
}

async function sendSignInCode(a: SecArgs, user: UserRecord): Promise<{ ok: boolean; retryAfter: number; error?: string }> {
  const slot = await takeSendSlot(a.kv, "signin", user.email, a.now, SIGNIN_CODES_PER_DAY);
  if (!slot.ok) {
    return { ok: false, retryAfter: slot.retryAfter, error: slot.daily ? "You've asked for the most sign-in codes allowed today. Use a recovery code, or try again tomorrow." : undefined };
  }
  const { code } = await issueChallenge(a.kv, "signin", user.id, a.now, SIGNIN_CODE_TTL_S);
  const ok = await sendEmail(a.env, signInCodeEmail(user.email, code, deviceLabel(a.request.headers.get("User-Agent"))), a.f);
  return { ok, retryAfter: RESEND_INTERVAL_S, ...(ok ? {} : { error: "We couldn't send the code just now. Tap Resend in a minute, or use a recovery code." }) };
}

/** Public routes (no session). Returns null for other paths. */
export async function handlePublicSecurityRoute(a: SecArgs, path: string): Promise<Response | null> {
  const { request, kv, cors, now } = a;
  if (request.method !== "POST") return null;

  if (path === "/auth/2fa/verify") {
    const body = (await readJson(request, 2000)) as Record<string, unknown> | null;
    const ticketStr = typeof body?.ticket === "string" ? body.ticket : "";
    const ticket = await readTicket(kv, ticketStr, now);
    const user = ticket ? await getUser(kv, ticket.uid) : null;
    if (!ticket || !user) return json({ error: TICKET_GONE, restart: true }, 400, cors);
    if ((await failedSignIns(kv, user.email)) >= MAX_FAILED_SIGNINS) return errorJson(429, LOCKED, cors);
    const rec = await readSec(kv, user.id);
    let method: SignInMethod = "password+code";
    if (body?.recovery !== undefined) {
      if (!(await spendRecoveryCode(rec, body.recovery))) {
        ticket.tries += 1;
        await recordFailedSignIn(kv, user.email);
        await audit("2fa_fail", user.id, { kind: "recovery" });
        if (ticket.tries >= 5) {
          await dropTicket(kv, ticketStr);
          return json({ error: "Too many wrong recovery codes. Please sign in again.", restart: true }, 400, cors);
        }
        await saveTicket(kv, ticketStr, ticket, now);
        const left = 5 - ticket.tries;
        return json({ error: `That recovery code isn't right or was already used. ${left} ${left === 1 ? "try" : "tries"} left.`, triesLeft: left }, 400, cors);
      }
      method = "password+recovery";
      await writeSec(kv, user.id, rec);
    } else {
      const code = normalizeCode(body?.code);
      if (!code) return errorJson(400, "Enter the 6-digit code from the email.", cors);
      const result = await checkCode(kv, "signin", user.id, code, now);
      if (!result.ok) {
        await audit("2fa_fail", user.id, { kind: result.reason });
        if (result.reason === "invalid") {
          return json({ error: `That code isn't right. ${result.triesLeft} ${result.triesLeft === 1 ? "try" : "tries"} left.`, triesLeft: result.triesLeft }, 400, cors);
        }
        if (result.reason === "locked") await recordFailedSignIn(kv, user.email);
        const error = result.reason === "locked" ? "Too many wrong codes. Tap Resend to get a new code." : "That code has expired. Tap Resend to get a new one.";
        return json({ error, mustResend: true }, 400, cors);
      }
    }
    await dropTicket(kv, ticketStr);
    await clearFailedSignIns(kv, user.email);
    const deviceId = ticket.deviceId ?? body?.device;
    if (body?.trust === true) {
      const fresh = pruneSec(await readSec(kv, user.id), now);
      trustDevice(fresh, await deviceHash(user.id, deviceId, request.headers.get("User-Agent")), now);
      await writeSec(kv, user.id, fresh);
    }
    const extra = method === "password+recovery" ? { recoveryLeft: recoveryLeft(rec) } : {};
    return issueSession(a, user, ticket.remember, method, deviceId, 200, extra);
  }

  if (path === "/auth/2fa/resend") {
    const body = (await readJson(request, 1000)) as Record<string, unknown> | null;
    const ticket = await readTicket(kv, body?.ticket, now);
    const user = ticket ? await getUser(kv, ticket.uid) : null;
    if (!ticket || !user) return json({ error: TICKET_GONE, restart: true }, 400, cors);
    const sent = await sendSignInCode(a, user);
    if (!sent.ok && !sent.error) {
      return json({ error: `Please wait ${sent.retryAfter} seconds before asking for another code.`, retryAfter: sent.retryAfter }, 429, { ...cors, "Retry-After": String(sent.retryAfter) });
    }
    if (!sent.ok) return json({ error: sent.error, retryAfter: sent.retryAfter }, sent.retryAfter > RESEND_INTERVAL_S ? 429 : 502, cors);
    return json({ ok: true, resendAfter: sent.retryAfter }, 200, noStore(cors));
  }

  if (path === "/auth/secure") {
    const body = (await readJson(request, 1000)) as Record<string, unknown> | null;
    const uid = await takeSecureLink(kv, body?.token);
    const user = uid ? await getUser(kv, uid) : null;
    if (!user) return json({ error: "This link has expired or was already used. If you still think someone else signed in, use “Forgot password?” on the sign-in page.", linkInvalid: true }, 400, cors);
    // Sign out everywhere: every session made before now stops working, trust is withdrawn.
    user.sessionsValidAfter = now;
    await putUser(kv, user);
    const rec = await readSec(kv, user.id);
    rec.sessions = [];
    delete rec.trusted;
    await writeSec(kv, user.id, rec);
    let emailSent = false;
    if (emailConfigured(a.env) && !user.email.endsWith(".invalid")) {
      const slot = await takeSendSlot(kv, "reset", user.email, now);
      if (slot.ok) {
        const { code, token } = await issueChallenge(kv, "reset", user.id, now);
        emailSent = await sendEmail(a.env, passwordResetEmail(user.email, code, challengeLink(resolveLinkBase(body?.linkBase, a.env), "reset", token), 30), a.f);
      }
    }
    await audit("secure_account", user.id, { emailSent });
    return json({ ok: true, emailSent, email: maskEmail(user.email) }, 200, noStore(cors));
  }
  return null;
}

/** Signed-in routes. Returns null for other paths. */
export async function handleSignedInSecurityRoute(a: SecArgs, path: string, auth: { user: UserRecord; token: string; session: SessionRecord }): Promise<Response | null> {
  const { request, kv, cors, now } = a;
  const { user, token, session } = auth;
  const method = request.method;

  /** Re-check the password (counts toward the same 15-minute lockout as sign-in). */
  const reauth = async (body: Record<string, unknown> | null): Promise<Response | null> => {
    if (!user.password) return errorJson(400, "2-step sign-in protects password sign-ins, and your account doesn't use a password. Passkeys and Google/Apple sign-in are already protected.", cors);
    if ((await failedSignIns(kv, user.email)) >= MAX_FAILED_SIGNINS) return errorJson(429, LOCKED, cors);
    const pw = typeof body?.password === "string" && body.password.length <= 256 ? body.password : "";
    if (!pw || !(await verifyPassword(pw, user.password))) {
      await recordFailedSignIn(kv, user.email);
      return errorJson(401, "That password isn't right.", cors);
    }
    return null;
  };

  if (path === "/auth/security" && method === "GET") {
    const rec = await readSec(kv, user.id);
    return json({ alerts: !rec.alertsOff, twoStep: Boolean(rec.twoStep), recoveryLeft: recoveryLeft(rec), hasPassword: Boolean(user.password), canTwoStep: Boolean(user.password) }, 200, noStore(cors));
  }

  if (path === "/auth/security/alerts" && method === "POST") {
    const body = (await readJson(request, 500)) as Record<string, unknown> | null;
    if (typeof body?.on !== "boolean") return errorJson(400, "Missing setting.", cors);
    const rec = await readSec(kv, user.id);
    if (body.on) delete rec.alertsOff;
    else rec.alertsOff = true;
    await writeSec(kv, user.id, rec);
    await audit("alerts", user.id, { on: body.on });
    return json({ ok: true, alerts: body.on }, 200, noStore(cors));
  }

  if ((path === "/auth/2fa/enable" || path === "/auth/2fa/disable" || path === "/auth/2fa/recovery") && method === "POST") {
    const body = (await readJson(request, 1000)) as Record<string, unknown> | null;
    const denied = await reauth(body);
    if (denied) return denied;
    await clearFailedSignIns(kv, user.email);
    const rec = await readSec(kv, user.id);
    if (path === "/auth/2fa/disable") {
      delete rec.twoStep;
      delete rec.recovery;
      delete rec.trusted;
      await writeSec(kv, user.id, rec);
      await clearChallenge(kv, "signin", user.id);
      await audit("2fa_off", user.id);
      return json({ ok: true, twoStep: false }, 200, noStore(cors));
    }
    if (path === "/auth/2fa/recovery" && !rec.twoStep) return errorJson(400, "Turn on 2-step sign-in first.", cors);
    if (path === "/auth/2fa/enable" && !rec.twoStep) rec.twoStep = { since: now };
    const recoveryCodes = await newRecoveryCodes(rec, now);
    await writeSec(kv, user.id, rec);
    await audit(path === "/auth/2fa/enable" ? "2fa_on" : "2fa_recovery_new", user.id);
    return json({ ok: true, twoStep: true, recoveryCodes }, 200, noStore(cors));
  }

  if (path === "/auth/sessions" && method === "GET") {
    return json({ sessions: await listSessions(kv, user, token, now) }, 200, noStore(cors));
  }

  if (path === "/auth/sessions/revoke" && method === "POST") {
    const body = (await readJson(request, 500)) as Record<string, unknown> | null;
    const result = await revokeSession(kv, user, token, body?.id);
    if (result === "current") return errorJson(400, "That's this device. Use Sign out instead.", cors);
    if (result === "missing") return errorJson(404, "That device is already signed out.", cors);
    await audit("session_revoke", user.id);
    return json({ ok: true, sessions: await listSessions(kv, user, token, now) }, 200, noStore(cors));
  }

  if (path === "/auth/sessions/revoke-others" && method === "POST") {
    const body = (await readJson(request, 500)) as Record<string, unknown> | null;
    // Every session (listed or from before the device list existed) ends; this device gets a new one.
    user.sessionsValidAfter = now;
    await putUser(kv, user);
    const kh = await sha256Hex(token);
    const rec = await readSec(kv, user.id);
    const mine = rec.sessions.find((s) => s.kh === kh);
    for (const s of rec.sessions) await kv.delete(`acct:sess:${s.kh}`);
    rec.sessions = [];
    await writeSec(kv, user.id, rec);
    await kv.delete(`acct:sess:${kh}`);
    await audit("session_revoke_others", user.id);
    return issueSession(a, user, session.remember, mine?.method ?? "refresh", body?.device);
  }

  if (path === "/auth/passkey/rename" && method === "POST") {
    const body = (await readJson(request, 1000)) as Record<string, unknown> | null;
    const pk = user.passkeys.find((p) => p.id === body?.id);
    if (!pk) return errorJson(404, "That passkey wasn't found.", cors);
    const name = typeof body?.name === "string" ? body.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LIMITS.passkeyNameMax) : "";
    if (!name) return errorJson(400, "Give the passkey a name.", cors);
    pk.name = name;
    await putUser(kv, user);
    return json({ ok: true, account: publicAccount(user) }, 200, noStore(cors));
  }
  return null;
}

/** Can this passkey be removed without leaving the account with no way to sign in? */
export function canRemovePasskey(user: UserRecord, id: unknown): boolean {
  const others = user.passkeys.filter((p) => p.id !== id).length;
  return Boolean(user.password) || Object.values(user.providers ?? {}).some(Boolean) || others > 0;
}
