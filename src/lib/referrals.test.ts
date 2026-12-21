import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanReferralCode, clearPendingReferral, dollars, PENDING_REF_KEY, PENDING_REF_MAX_AGE_MS, pendingReferral, savePendingReferral, shareText } from "./referrals";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

test("invite codes: forgiving input, strict alphabet", () => {
  assert.equal(cleanReferralCode(" ab-23de "), null); // 6 chars
  assert.equal(cleanReferralCode("abc 234d"), "ABC234D");
  assert.equal(cleanReferralCode("ABC0234"), null); // 0 never used
  assert.equal(cleanReferralCode(undefined), null);
});

test("a code from an invite link is kept on the device for 60 days, then forgotten", () => {
  const s = memStore();
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(savePendingReferral("abc234d", s, now), "ABC234D");
  assert.equal(pendingReferral(s, now + 1000), "ABC234D");
  assert.equal(pendingReferral(s, now + PENDING_REF_MAX_AGE_MS + 1), null);
  assert.equal(s.m.has(PENDING_REF_KEY), false);
  savePendingReferral("ABC234D", s, now);
  clearPendingReferral(s);
  assert.equal(pendingReferral(s, now), null);
  assert.equal(savePendingReferral("bad", s, now), null);
  assert.equal(s.m.size, 0);
});

test("share text and money format", () => {
  assert.equal(dollars(500), "$5");
  assert.equal(dollars(999), "$9.99");
  assert.match(shareText({ friendDiscountCents: 500 }), /\$5 off your first month of Elite/);
});

test("Settings shows the invite panel; checkout sends the saved code; terms have the referral section", () => {
  const root = process.cwd();
  const settings = readFileSync(join(root, "src/components/settings-view.tsx"), "utf8");
  assert.match(settings, /<ReferralPanel \/>/);
  const billing = readFileSync(join(root, "src/lib/billing-client.ts"), "utf8");
  assert.match(billing, /ref: pendingReferral\(\)/);
  const terms = readFileSync(join(root, "src/app/subscriptions/page.tsx"), "utf8");
  assert.match(terms, /id="referrals"/);
  assert.match(terms, /up to 12 credits/);
  assert.match(terms, /within\s+14 days/);
  const panel = readFileSync(join(root, "src/components/referral-panel.tsx"), "utf8");
  assert.match(panel, /if \(!purchasable\) return null/); // never in the store apps
});
