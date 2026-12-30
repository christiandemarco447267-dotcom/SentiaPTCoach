import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cleanRecovery, deviceId, passkeyNudgeDue, PASSKEY_SNOOZE_KEY, relativeTime, securityCheckup, snoozePasskeyNudge } from "./account-security";
import { AccountError, accountApi, isTwoStepNeeded } from "./sentia-accounts";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

const NOW = Date.UTC(2026, 11, 30, 15);
const acct = (passkeys: { id: string }[] = []) => ({ id: "u_abc", passkeys: passkeys.map((p) => ({ ...p, name: "x", createdAt: "" })) });

test("passkey nudge: shows when supported and none on this device; Not now snoozes 30 days per account", () => {
  const store = memStore();
  assert.equal(passkeyNudgeDue(acct(), { supported: false, devicePasskeyId: null, now: NOW, store }), false);
  assert.equal(passkeyNudgeDue(acct(), { supported: true, devicePasskeyId: null, now: NOW, store }), true);
  // A passkey made on another device doesn't count for this one.
  assert.equal(passkeyNudgeDue(acct([{ id: "other" }]), { supported: true, devicePasskeyId: null, now: NOW, store }), true);
  assert.equal(passkeyNudgeDue(acct([{ id: "mine" }]), { supported: true, devicePasskeyId: "mine", now: NOW, store }), false);
  // Removed on the server but the marker is still here → ask again.
  assert.equal(passkeyNudgeDue(acct([]), { supported: true, devicePasskeyId: "mine", now: NOW, store }), true);
  snoozePasskeyNudge("u_abc", NOW, 30, store);
  assert.equal(passkeyNudgeDue(acct(), { supported: true, devicePasskeyId: null, now: NOW + 29 * 86400_000, store }), false);
  assert.equal(passkeyNudgeDue(acct(), { supported: true, devicePasskeyId: null, now: NOW + 30 * 86400_000 + 1, store }), true);
  assert.equal(passkeyNudgeDue({ ...acct(), id: "u_other" }, { supported: true, devicePasskeyId: null, now: NOW, store }), true);
  // Corrupt storage doesn't crash and doesn't block.
  store.setItem(PASSKEY_SNOOZE_KEY, "{not json");
  assert.equal(passkeyNudgeDue(acct(), { supported: true, devicePasskeyId: null, now: NOW, store }), true);
  for (let i = 0; i < 30; i += 1) snoozePasskeyNudge(`u_${i}`, NOW + i, 30, store);
  assert.ok(Object.keys(JSON.parse(store.getItem(PASSKEY_SNOOZE_KEY) ?? "{}")).length <= 20);
});

test("device id: random, stable, base64url; no storage → undefined", () => {
  const store = memStore();
  const a = deviceId(store);
  assert.match(a ?? "", /^[A-Za-z0-9_-]{22}$/);
  assert.equal(deviceId(store), a);
  assert.notEqual(deviceId(memStore()), a);
  assert.equal(deviceId(null), undefined);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => undefined };
  assert.equal(deviceId(broken), undefined);
});

test("recovery code input + relative times + checkup", () => {
  assert.equal(cleanRecovery(" ABCD-2345 "), "abcd-2345");
  assert.equal(cleanRecovery("ab cd 23 45!!"), "abcd2345");
  assert.equal(relativeTime(new Date(NOW - 30_000).toISOString(), NOW), "Active now");
  assert.equal(relativeTime(new Date(NOW - 5 * 60_000).toISOString(), NOW), "5 minutes ago");
  assert.equal(relativeTime(new Date(NOW - 3600_000).toISOString(), NOW), "1 hour ago");
  assert.equal(relativeTime(new Date(NOW - 2 * 86400_000).toISOString(), NOW), "2 days ago");
  assert.equal(relativeTime("nope", NOW), "");
  assert.deepEqual(securityCheckup({ passkeys: [], hasPassword: true }, null), { passkey: false, twoStep: false, alerts: false, done: 0, total: 3 });
  assert.deepEqual(securityCheckup({ passkeys: [{ id: "a", name: "", createdAt: "" }], hasPassword: true }, { twoStep: true, alerts: true }), { passkey: true, twoStep: true, alerts: true, done: 3, total: 3 });
  // No password (Google / passkey only): 2-step isn't part of the checkup.
  assert.deepEqual(securityCheckup({ passkeys: [], hasPassword: false }, { twoStep: false, alerts: true }), { passkey: false, twoStep: null, alerts: true, done: 1, total: 2 });
});

test("2-step answer is recognised; a session answer is not", () => {
  assert.equal(isTwoStepNeeded({ needsTwoStep: true, ticket: "t".repeat(43) }), true);
  assert.equal(isTwoStepNeeded({ token: "x", account: {} }), false);
  assert.equal(isTwoStepNeeded(null), false);
});

test("accountApi gives up after timeoutMs with a plain message", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((_: unknown, init?: RequestInit) =>
    new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as typeof fetch;
  try {
    const started = Date.now();
    await assert.rejects(accountApi("/auth/security", { timeoutMs: 50 }), (e: unknown) => e instanceof AccountError && e.status === 0 && /took too long/.test(e.message));
    assert.ok(Date.now() - started < 2000);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("UI guards: code field autofocus + one-time-code; 2-step trust option; nudge copy; security section ids", () => {
  const verify = readFileSync("src/components/auth/sentia-verify.tsx", "utf8");
  assert.match(verify, /autoComplete="one-time-code"/);
  const two = readFileSync("src/components/auth/two-step.tsx", "utf8");
  assert.match(two, /Trust this device for 30 days/);
  assert.match(two, /autoFocus/);
  assert.match(two, /Use a recovery code/);
  const forms = readFileSync("src/components/auth/sentia-auth-forms.tsx", "utf8");
  assert.match(forms, /Sign in faster next time — add a passkey/);
  assert.match(forms, /Not now/);
  const sec = readFileSync("src/components/auth/security-section.tsx", "utf8");
  for (const s of ['id="security"', "Security checkup", "Signed-in devices", "Sign out everywhere else", "New sign-in alerts", "2-step sign-in", 'role="switch"']) assert.ok(sec.includes(s), s);
  const privacy = readFileSync("src/app/privacy/page.tsx", "utf8");
  assert.match(privacy, /city and country\s+only; never your IP address/);
});

test("help chat answers security questions", async () => {
  const { bestFaq } = await import("./support-faq");
  const id = (q: string) => (bestFaq(q) as { id?: string } | null)?.id ?? (bestFaq(q) as { faq?: { id: string } } | null)?.faq?.id;
  assert.equal(id("how do I turn on two-factor authentication"), "two-step");
  assert.equal(id("I lost my recovery code"), "two-step");
  assert.equal(id("someone signed in to my account, wasn't me"), "sign-in-alerts");
  assert.equal(id("how do I sign out everywhere"), "sign-in-alerts");
});
