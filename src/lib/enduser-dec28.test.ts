// Dec 28, 2026 end-user pass: verify-screen spam hint, sign-up counting for Google/Apple, setup done vs skipped.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ANALYTICS_EVENTS, FUNNEL_STEPS } from "./analytics";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("the code screen tells people to check spam or Junk, then Resend (with the cooldown kept)", () => {
  const src = read("../components/auth/sentia-verify.tsx");
  assert.match(src, /Didn&apos;t get it\? Check spam or Junk, then Resend\./);
  assert.match(src, /Resend code in \$\{left\}s/);
  assert.match(src, /add no-reply@sentiacoach\.com to your contacts/);
});

test("Google and Apple sign-ups count in the sign-up funnel step, with the method", async () => {
  const { isNewAccount } = await import("./sentia-accounts");
  const now = Date.parse("2026-12-28T17:00:00Z");
  assert.equal(isNewAccount({ createdAt: "2026-12-28T16:59:30Z" }, now), true);
  assert.equal(isNewAccount({ createdAt: "2026-12-20T10:00:00Z" }, now), false);
  assert.equal(isNewAccount({ createdAt: "not a date" }, now), false);
  for (const m of ["signup_email", "signup_google", "signup_apple"]) assert.ok((ANALYTICS_EVENTS as readonly string[]).includes(m), m);
  const forms = read("../components/auth/sentia-auth-forms.tsx");
  assert.equal(forms.match(/if \(isNew\) trackSignup\(provider\)/g)?.length, 2); // sign-in and sign-up screens
  assert.match(forms, /trackSignup\("email"\)/);
});

test("profile setup counts finished and skipped separately", () => {
  assert.ok(FUNNEL_STEPS.indexOf("setup_skipped") === FUNNEL_STEPS.indexOf("setup_done") + 1);
  const src = read("../components/profile-setup.tsx");
  assert.match(src, /trackFunnel\(finished \? "setup_done" : "setup_skipped"\)/);
  assert.match(src, /isLast \? save\(true\)/);
  assert.match(src, /onClick=\{\(\) => save\(false\)\} aria-label="Skip profile setup"/);
});
