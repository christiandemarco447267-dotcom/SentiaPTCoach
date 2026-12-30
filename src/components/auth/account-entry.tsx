"use client";

import dynamic from "next/dynamic";
import { ACCOUNT_PROVIDER } from "@/lib/account-provider";
import { NotConfigured } from "./auth-card";

// The sign-in / sign-up screens for Sentia accounts (served by the Sentia API worker). They load on
// demand; with accounts switched off (NEXT_PUBLIC_SENTIA_ACCOUNTS=off) the pages say so instead.
const SentiaSignIn = dynamic(() => import("./sentia-auth-forms").then((m) => m.SentiaSignInForm));
const SentiaSignUp = dynamic(() => import("./sentia-auth-forms").then((m) => m.SentiaSignUpForm));
const SentiaForgot = dynamic(() => import("./sentia-verify").then((m) => m.SentiaForgotPassword));
const SentiaVerify = dynamic(() => import("./sentia-verify").then((m) => m.SentiaVerifyLinkPage));
const SentiaReset = dynamic(() => import("./sentia-verify").then((m) => m.SentiaResetLinkPage));

export function SignInEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaSignIn />;
  return <NotConfigured />;
}

export function SignUpEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaSignUp />;
  return <NotConfigured />;
}

export function ForgotPasswordEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaForgot />;
  return <NotConfigured />;
}

/** /verify — the "Confirm my email" button in the verification email (Sentia accounts). */
export function VerifyEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaVerify />;
  return <NotConfigured />;
}

/** /reset-password — the "Choose a new password" button in the reset email (Sentia accounts). */
export function ResetPasswordEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaReset />;
  return <NotConfigured />;
}

const SentiaSecure = dynamic(() => import("./secure-account").then((m) => m.SecureAccountPage));

/** /secure-account — the "Wasn't you? Secure your account" button in a new-sign-in email. */
export function SecureAccountEntry() {
  if (ACCOUNT_PROVIDER === "sentia") return <SentiaSecure />;
  return <NotConfigured />;
}
