import assert from "node:assert/strict";
import { test } from "node:test";
import {
  friendlyAuthError,
  isMfaNotEnabledError,
  MFA_NOT_ENABLED_MESSAGE,
  safeNextPath,
} from "./auth-helpers";

test("safeNextPath only allows same-site paths", () => {
  assert.equal(safeNextPath("/app/settings"), "/app/settings");
  assert.equal(safeNextPath(null), "/app");
  assert.equal(safeNextPath("https://evil.example"), "/app");
  assert.equal(safeNextPath("//evil.example"), "/app");
  assert.equal(safeNextPath("/\\evil.example"), "/app");
  assert.equal(safeNextPath("/app\r\nSet-Cookie: x"), "/app");
});

test("MFA-not-enabled errors are recognised and explained", () => {
  assert.equal(isMfaNotEnabledError("auth/operation-not-allowed"), true);
  assert.equal(isMfaNotEnabledError("auth/internal-error", "SMS based MFA not enabled"), true);
  assert.equal(isMfaNotEnabledError("auth/internal-error", "boom"), false);
  assert.equal(isMfaNotEnabledError("auth/invalid-verification-code"), false);
  const err = Object.assign(new Error("Firebase: Error (auth/operation-not-allowed)."), { code: "auth/operation-not-allowed" });
  assert.equal(friendlyAuthError(err), MFA_NOT_ENABLED_MESSAGE);
});

test("friendlyAuthError maps known codes and never leaks raw messages", () => {
  assert.equal(friendlyAuthError({ code: "auth/invalid-credential" }), "Email or password is incorrect.");
  assert.equal(friendlyAuthError(new Error("internal stack details"), "fallback"), "fallback");
});
