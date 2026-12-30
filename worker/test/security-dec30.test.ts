/* eslint-disable @typescript-eslint/no-explicit-any -- loose JSON in tests */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../src/index";
import { resetAccountLimiters } from "../src/accounts";
import { createSession, hashPassword, putEmailPointer, putUser, type UserRecord } from "../src/auth";
import { canRemovePasskey } from "../src/security-routes";
import {
  ALERTS_PER_DAY,
  deviceLabel,
  emptySec,
  maskEmail,
  MAX_SESSIONS,
  newRecoveryCodes,
  normalizeRecovery,
  pruneSec,
  RECOVERY_CODE_COUNT,
  TRUST_MS,
  spendRecoveryCode,
} from "../src/security";
import { ctx, FakeKV, makeEnv, PAGES, RESEND_KEY, resendMock } from "./helpers";

const NOW = Date.UTC(2026, 11, 30, 15, 0, 0);
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEV_A = "deviceAAAAAAAAAAAAAAAAAAAA";
const DEV_B = "deviceBBBBBBBBBBBBBBBBBBBB";
const PW = "a long passphrase";

let mail = resendMock();
let kv: FakeKV;
let env: ReturnType<typeof makeEnv>;

function req(path: string, init: { body?: unknown; token?: string; ua?: string; cf?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9", Origin: PAGES, "User-Agent": init.ua ?? IPHONE };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const r = new Request(`https://api.test${path}`, { method: init.body === undefined ? "GET" : "POST", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  if (init.cf) Object.defineProperty(r, "cf", { value: init.cf });
  return r;
}

async function call(path: string, init: Parameters<typeof req>[1] = {}, now = NOW) {
  const res = await handle(req(path, init), env, ctx, mail.f, now);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Record<string, any> };
}

async function signUp(email = "ana@example.com", device = DEV_A) {
  await call("/auth/signup", { body: { email, password: PW } });
  return call("/auth/verify", { body: { email, code: mail.codeOf(), remember: true, device } });
}

const signIn = (device: string, ua = IPHONE, now = NOW, email = "ana@example.com", cf?: Record<string, string>) =>
  call("/auth/signin", { body: { email, password: PW, remember: true, device }, ua, ...(cf ? { cf } : {}) }, now);

const alerts = () => mail.sent.filter((e) => e.subject === "New sign-in to Sentia");

beforeEach(() => {
  resetAccountLimiters();
  mail = resendMock();
  kv = new FakeKV();
  env = makeEnv({ RESEND_API_KEY: RESEND_KEY }, kv);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("helpers", () => {
  it("labels devices coarsely", () => {
    expect(deviceLabel(IPHONE)).toBe("Safari on iPhone");
    expect(deviceLabel(WIN)).toBe("Chrome on Windows");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15")).toBe("Safari on Mac");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131 Safari/537.36 Edg/131.0")).toBe("Edge on Windows");
    expect(deviceLabel("Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0")).toBe("Firefox on Android");
    expect(deviceLabel(null)).toBe("Unknown device");
  });
  it("masks emails", () => {
    expect(maskEmail("ana@example.com")).toBe("a•••@example.com");
    expect(maskEmail("bad")).toBe("your email");
  });
  it("makes 10 recovery codes, stores only hashes, each works once", async () => {
    const rec = emptySec();
    const codes = await newRecoveryCodes(rec, NOW);
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(JSON.stringify(rec)).not.toContain(codes[0]!.replace("-", ""));
    expect(await spendRecoveryCode(rec, ` ${codes[3]!.toUpperCase()} `)).toBe(true);
    expect(await spendRecoveryCode(rec, codes[3])).toBe(false);
    expect(rec.recovery!.hashes).toHaveLength(9);
    expect(await spendRecoveryCode(rec, "zzzz-zzzz")).toBe(false);
    expect(normalizeRecovery("ab1c-defg")).toBeNull();
    expect(normalizeRecovery("abcd defg")).toBe("abcddefg");
  });
  it("prunes expired sessions and trust", () => {
    const rec = emptySec();
    rec.sessions = [
      { sid: "a1b2c3", kh: "x", dh: "d", label: "l", createdAt: NOW - 10, lastActive: NOW, exp: NOW - 1, method: "password" },
      { sid: "a1b2c4", kh: "y", dh: "d", label: "l", createdAt: NOW - 10, lastActive: NOW, exp: NOW + 1000, method: "password" },
      { sid: "a1b2c5", kh: "z", dh: "d", label: "l", createdAt: NOW - 100, lastActive: NOW, exp: NOW + 1000, method: "password" },
    ];
    rec.trusted = [{ dh: "d", exp: NOW - 1 }];
    pruneSec(rec, NOW, NOW - 50);
    expect(rec.sessions.map((s) => s.sid)).toEqual(["a1b2c4"]);
    expect(rec.trusted).toEqual([]);
  });
  it("guards the last sign-in method", () => {
    const pk = { id: "pk1", publicKey: "x", counter: 0, name: "iPhone", createdAt: "" };
    const base: UserRecord = { id: "u_abcdefghijkl", email: "a@b.co", name: "", createdAt: "", passkeys: [pk] };
    expect(canRemovePasskey(base, "pk1")).toBe(false);
    expect(canRemovePasskey({ ...base, passkeys: [pk, { ...pk, id: "pk2" }] }, "pk1")).toBe(true);
    expect(canRemovePasskey({ ...base, providers: { google: "123" } }, "pk1")).toBe(true);
  });
});

describe("new-device sign-in alerts", () => {
  it("no alert on sign-up or the same device; alert with device, place and time ET on a new one", async () => {
    await signUp();
    expect((await signIn(DEV_A)).status).toBe(200);
    expect(alerts()).toHaveLength(0);
    const res = await signIn(DEV_B, WIN, NOW + 60_000, "ana@example.com", { city: "Silver Spring", country: "US", latitude: "39.0", region: "Maryland" });
    expect(res.status).toBe(200);
    expect(alerts()).toHaveLength(1);
    const e = alerts()[0]!;
    expect(e.to).toEqual(["ana@example.com"]);
    expect(e.text).toContain("Device: Chrome on Windows");
    expect(e.text).toContain("Approximate place: Silver Spring, US");
    expect(e.text).not.toContain("Maryland");
    expect(e.text).not.toContain("39.0");
    expect(e.text).not.toContain("203.0.113");
    expect(e.text).toMatch(/Time: Dec 30, 2026, 10:01 AM ET/);
    expect(e.text).toMatch(/secure-account\/\?token=/);
    // Same new device again: no second alert.
    await signIn(DEV_B, WIN, NOW + 200_000);
    expect(alerts()).toHaveLength(1);
  });

  it("is off when the user turns it off, and rate-limited per account", async () => {
    const up = await signUp();
    const token = up.body.token as string;
    expect((await call("/auth/security", { token })).body.alerts).toBe(true);
    expect((await call("/auth/security/alerts", { token, body: { on: false } })).body.alerts).toBe(false);
    await signIn("deviceCCCCCCCCCCCCCCCCCC", WIN, NOW + 120_000);
    expect(alerts()).toHaveLength(0);
    await call("/auth/security/alerts", { token, body: { on: true } });
    for (let i = 0; i < ALERTS_PER_DAY + 3; i += 1) await signIn(`deviceNew${i}xxxxxxxxxxxxxx`, WIN, NOW + 200_000 + i * 61_000);
    expect(alerts()).toHaveLength(ALERTS_PER_DAY);
    // Next day the budget is back.
    await signIn("deviceTomorrowxxxxxxxxxx", WIN, NOW + 26 * 3600_000);
    expect(alerts()).toHaveLength(ALERTS_PER_DAY + 1);
  });

  it("'Wasn't you?' signs out everywhere, emails a reset link, works once", async () => {
    const up = await signUp();
    const b = await signIn(DEV_B, WIN, NOW + 60_000);
    const token = mail.tokenOf(alerts()[0]);
    const res = await call("/auth/secure", { body: { token } }, NOW + 120_000);
    expect(res.status).toBe(200);
    expect(res.body.emailSent).toBe(true);
    expect(mail.last()!.subject).toMatch(/password reset code/);
    expect((await call("/auth/me", { token: up.body.token }, NOW + 130_000)).status).toBe(401);
    expect((await call("/auth/me", { token: b.body.token }, NOW + 130_000)).status).toBe(401);
    expect((await call("/auth/secure", { body: { token } }, NOW + 140_000)).body.linkInvalid).toBe(true);
    // Signing in again afterwards works.
    expect((await signIn(DEV_A, IPHONE, NOW + 150_000)).status).toBe(200);
  });
});

describe("signed-in devices", () => {
  it("lists sessions, marks this device, signs out one and everywhere else", async () => {
    const a = await signUp();
    const b = await signIn(DEV_B, WIN, NOW + 1000);
    const c = await signIn(DEV_A, IPHONE, NOW + 2000);
    const list = await call("/auth/sessions", { token: a.body.token }, NOW + 3000);
    expect(list.body.sessions).toHaveLength(3);
    expect(list.body.sessions[0].current).toBe(true);
    expect(JSON.stringify(list.body)).not.toMatch(/"kh"|"dh"|203\.0/);
    const winRow = list.body.sessions.find((s: any) => s.label === "Chrome on Windows");
    const mine = list.body.sessions[0];
    expect((await call("/auth/sessions/revoke", { token: a.body.token, body: { id: mine.id } }, NOW + 4000)).status).toBe(400);
    const r = await call("/auth/sessions/revoke", { token: a.body.token, body: { id: winRow.id } }, NOW + 4000);
    expect(r.status).toBe(200);
    expect(r.body.sessions).toHaveLength(2);
    expect((await call("/auth/me", { token: b.body.token }, NOW + 5000)).status).toBe(401);
    expect((await call("/auth/sessions/revoke", { token: a.body.token, body: { id: winRow.id } }, NOW + 5000)).status).toBe(404);
    const others = await call("/auth/sessions/revoke-others", { token: a.body.token, body: { device: DEV_A } }, NOW + 6000);
    expect(others.status).toBe(200);
    expect(others.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await call("/auth/me", { token: c.body.token }, NOW + 7000)).status).toBe(401);
    expect((await call("/auth/me", { token: a.body.token }, NOW + 7000)).status).toBe(401);
    expect((await call("/auth/me", { token: others.body.token }, NOW + 7000)).status).toBe(200);
    const after = await call("/auth/sessions", { token: others.body.token }, NOW + 8000);
    expect(after.body.sessions).toHaveLength(1);
    expect(alerts()).toHaveLength(1); // only DEV_B was new
  });

  it("indexes a session made before the device list existed on /auth/me, touches lastActive at most hourly", async () => {
    await signUp();
    const uid = [...kv.store.keys()].find((k) => k.startsWith("acct:user:"))!.slice("acct:user:".length);
    const legacy = await createSession(kv as unknown as KVNamespace, uid, true, NOW);
    expect((await call("/auth/me", { token: legacy.token }, NOW + 1000)).status).toBe(200);
    const list = await call("/auth/sessions", { token: legacy.token }, NOW + 2000);
    expect(list.body.sessions.filter((s: any) => s.current)).toHaveLength(1);
    const writes = kv.writes;
    await call("/auth/me", { token: legacy.token }, NOW + 60_000);
    expect(kv.writes).toBe(writes);
    await call("/auth/me", { token: legacy.token }, NOW + 2 * 3600_000);
    expect(kv.writes).toBe(writes + 1);
  });

  it("keeps at most 30 sessions (oldest signed out)", async () => {
    const first = await signUp();
    for (let i = 0; i < MAX_SESSIONS; i += 1) {
      resetAccountLimiters();
      expect((await signIn(DEV_A, IPHONE, NOW + (i + 1) * 1000)).status).toBe(200);
    }
    expect((await call("/auth/me", { token: first.body.token }, NOW + 40_000)).status).toBe(401);
  });

  it("signing out removes the row; deleting the account removes the security record", async () => {
    const a = await signUp();
    const b = await signIn(DEV_B, WIN, NOW + 1000);
    await call("/auth/signout", { token: b.body.token, body: {} }, NOW + 2000);
    expect((await call("/auth/sessions", { token: a.body.token }, NOW + 3000)).body.sessions).toHaveLength(1);
    expect((await call("/auth/delete", { token: a.body.token, body: { password: PW } }, NOW + 4000)).status).toBe(200);
    expect([...kv.store.keys()].filter((k) => k.startsWith("acct:sec:") || k.startsWith("acct:sess:"))).toEqual([]);
  });
});

describe("2-step sign-in", () => {
  async function turnOn() {
    const up = await signUp();
    const token = up.body.token as string;
    expect((await call("/auth/2fa/enable", { token, body: { password: "wrong password!" } })).status).toBe(401);
    const on = await call("/auth/2fa/enable", { token, body: { password: PW } });
    expect(on.status).toBe(200);
    expect(on.body.recoveryCodes).toHaveLength(10);
    const sec = await call("/auth/security", { token });
    expect(sec.body).toMatchObject({ twoStep: true, recoveryLeft: 10 });
    return { token, codes: on.body.recoveryCodes as string[] };
  }

  it("asks for an emailed code after the password; no session before it; right code signs in", async () => {
    await turnOn();
    const res = await signIn(DEV_B, WIN, NOW + 1000);
    expect(res.status).toBe(200);
    expect(res.body.needsTwoStep).toBe(true);
    expect(res.body.token).toBeUndefined();
    expect(res.body.email).toBe("a•••@example.com");
    expect(mail.last()!.subject).toMatch(/sign-in code/);
    const code = mail.codeOf();
    const wrong = code === "000000" ? "111111" : "000000";
    const bad = await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code: wrong } }, NOW + 2000);
    expect(bad.body).toMatchObject({ triesLeft: 4 });
    const ok = await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code: ` ${code.slice(0, 3)} ${code.slice(3)} ` }, ua: WIN }, NOW + 3000);
    expect(ok.status).toBe(200);
    expect(ok.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Ticket is single use.
    expect((await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code } }, NOW + 4000)).body.restart).toBe(true);
    // A wrong password never reaches the 2-step step (no code email, same error as always).
    const sent = mail.sent.length;
    const wrongPw = await call("/auth/signin", { body: { email: "ana@example.com", password: "not the password" } }, NOW + 5000);
    expect(wrongPw.status).toBe(401);
    expect(mail.sent.length).toBe(sent);
  });

  it("5 wrong codes kill the code; resend gives a new one; expiry after 10 minutes", async () => {
    await turnOn();
    const res = await signIn(DEV_B, WIN, NOW + 1000);
    const code = mail.codeOf();
    const wrong = code === "000000" ? "111111" : "000000";
    let last: any;
    for (let i = 0; i < 5; i += 1) last = await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code: wrong } }, NOW + 2000 + i);
    expect(last.body.mustResend).toBe(true);
    expect((await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code } }, NOW + 3000)).body.mustResend).toBe(true);
    expect((await call("/auth/2fa/resend", { body: { ticket: res.body.ticket } }, NOW + 4000)).status).toBe(429); // 60 s gap
    const again = await call("/auth/2fa/resend", { body: { ticket: res.body.ticket } }, NOW + 62_000);
    expect(again.body).toMatchObject({ ok: true, resendAfter: 60 });
    const fresh = mail.codeOf();
    expect((await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code: fresh } }, NOW + 62_000 + 11 * 60_000)).body.restart).toBe(true);
  });

  it("trust this device skips the code for 30 days, then asks again", async () => {
    await turnOn();
    const res = await signIn(DEV_B, WIN, NOW + 1000);
    await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, code: mail.codeOf(), trust: true }, ua: WIN }, NOW + 2000);
    expect((await signIn(DEV_B, WIN, NOW + 3600_000)).body.token).toBeDefined();
    expect((await signIn("deviceOtherxxxxxxxxxxxxxx", WIN, NOW + 3600_000 + 61_000)).body.needsTwoStep).toBe(true);
    expect((await signIn(DEV_B, WIN, NOW + 2000 + TRUST_MS + 1000)).body.needsTwoStep).toBe(true);
  });

  it("recovery codes work once; 5 wrong ones end the attempt and count toward the lockout", async () => {
    const { codes } = await turnOn();
    const res = await signIn(DEV_B, WIN, NOW + 1000);
    const ok = await call("/auth/2fa/verify", { body: { ticket: res.body.ticket, recovery: codes[0] } }, NOW + 2000);
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryLeft).toBe(9);
    const res2 = await signIn(DEV_B, WIN, NOW + 70_000);
    const reused = await call("/auth/2fa/verify", { body: { ticket: res2.body.ticket, recovery: codes[0] } }, NOW + 71_000);
    expect(reused.status).toBe(400);
    let last: any;
    for (let i = 0; i < 4; i += 1) last = await call("/auth/2fa/verify", { body: { ticket: res2.body.ticket, recovery: "zzzz-zzzz" } }, NOW + 72_000 + i);
    expect(last.body.restart).toBe(true);
  });

  it("locks out after 10 failures (passwords + codes) like sign-in", async () => {
    const { codes } = await turnOn();
    for (let i = 0; i < 10; i += 1) await call("/auth/signin", { body: { email: "ana@example.com", password: `wrong pass ${i}` } }, NOW + 1000 + i);
    expect((await signIn(DEV_B, WIN, NOW + 2000)).status).toBe(429);
    expect(codes).toHaveLength(10);
  });

  it("passkey-less accounts and accounts without a password can't turn it on; turning off needs the password", async () => {
    const { token } = await turnOn();
    expect((await call("/auth/2fa/disable", { token, body: { password: "nope nope nope" } })).status).toBe(401);
    const regen = await call("/auth/2fa/recovery", { token, body: { password: PW } });
    expect(regen.body.recoveryCodes).toHaveLength(10);
    expect((await call("/auth/2fa/disable", { token, body: { password: PW } })).body.twoStep).toBe(false);
    expect((await signIn(DEV_B, WIN, NOW + 5000)).body.token).toBeDefined();
    // Google-only account: no password → 2-step not offered.
    const user: UserRecord = { id: "u_googleonly000", email: "g@example.com", name: "", createdAt: new Date(NOW).toISOString(), passkeys: [], providers: { google: "sub1" } };
    await putUser(kv as unknown as KVNamespace, user);
    const s = await createSession(kv as unknown as KVNamespace, user.id, true, NOW);
    expect((await call("/auth/2fa/enable", { token: s.token, body: { password: "anything12" } })).status).toBe(400);
    expect((await call("/auth/security", { token: s.token })).body.canTwoStep).toBe(false);
  });
});

describe("passkeys: rename + last-method guard", () => {
  it("renames, and refuses to remove the only way to sign in", async () => {
    const pk = { id: "cred_only_one_123456", publicKey: "x", counter: 0, name: "iPhone", createdAt: new Date(NOW).toISOString() };
    const user: UserRecord = { id: "u_passkeyonly00", email: "p@example.com", name: "", createdAt: new Date(NOW).toISOString(), passkeys: [pk] };
    await putUser(kv as unknown as KVNamespace, user);
    await putEmailPointer(kv as unknown as KVNamespace, user);
    const s = await createSession(kv as unknown as KVNamespace, user.id, true, NOW);
    const renamed = await call("/auth/passkey/rename", { token: s.token, body: { id: pk.id, name: "  Work\u0007 laptop " } });
    expect(renamed.body.account.passkeys[0].name).toBe("Work laptop");
    expect((await call("/auth/passkey/rename", { token: s.token, body: { id: pk.id, name: "  " } })).status).toBe(400);
    const rm = await call("/auth/passkey/remove", { token: s.token, body: { id: pk.id } });
    expect(rm.status).toBe(409);
    expect(rm.body.lastMethod).toBe(true);
    // With a password it can go.
    const withPw = { ...user, password: await hashPassword(PW) };
    await putUser(kv as unknown as KVNamespace, withPw);
    expect((await call("/auth/passkey/remove", { token: s.token, body: { id: pk.id } })).status).toBe(200);
  });
});
