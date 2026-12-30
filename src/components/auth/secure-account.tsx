"use client";

// /secure-account?token=… — "Wasn't you? Secure your account" from a new-sign-in email.
// Nothing happens until the person taps the button (mail scanners that open links can't trigger it).
// Then: every session ends (this device too), trusted devices are forgotten, and a password-reset
// email goes out.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { AccountError, endSentiaSession, linkBase, tokenFromLocation } from "@/lib/sentia-accounts";
import { secureAccount } from "@/lib/account-security";
import { AuthCard, FormMessage } from "./auth-card";

export function SecureAccountPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [phase, setPhase] = useState<"ready" | "working" | "done" | "failed">("ready");
  const [result, setResult] = useState<{ emailSent: boolean; email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const t = tokenFromLocation(window.location.search, window.location.hash);
    // Drop the token from the address bar (and history) right away.
    if (t) window.history.replaceState(null, "", window.location.pathname);
    const id = window.setTimeout(() => {
      setToken(t);
      buttonRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const go = async () => {
    if (!token || phase === "working") return;
    setPhase("working");
    setError(null);
    try {
      const r = await secureAccount(token, linkBase());
      await endSentiaSession().catch(() => undefined);
      setResult(r);
      setPhase("done");
    } catch (e) {
      setError(e instanceof AccountError ? e.message : "That didn't work. Please try again.");
      setPhase(e instanceof AccountError && e.body?.linkInvalid ? "failed" : "ready");
    }
  };

  if (phase === "done" && result) {
    return (
      <AuthCard title="Your account is secured" subtitle="Every device has been signed out, including this one.">
        <p className="muted" style={{ margin: 0 }} role="status">
          {result.emailSent
            ? `We emailed ${result.email} a link to choose a new password. Do that now, then sign in again.`
            : "Next, choose a new password with “Forgot password?” so whoever signed in can't get back in."}
        </p>
        <div className="stack gap-sm">
          <Link href="/forgot-password" className="btn btn-primary">
            {result.emailSent ? "I didn't get the email" : "Choose a new password"}
          </Link>
          <Link href="/signin" className="btn">
            Sign in
          </Link>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Tip: in Settings → Security you can add a passkey and turn on 2-step sign-in. Questions? <a href="mailto:support@sentiacoach.com">support@sentiacoach.com</a>
        </p>
      </AuthCard>
    );
  }

  if (phase === "failed" || token === null) {
    return (
      <AuthCard title="That link didn't work" subtitle={error ?? "This link is missing, expired, or was already used."}>
        <p className="muted small" style={{ margin: 0 }}>
          If you still think someone else signed in, change your password now: it signs every device out.
        </p>
        <div className="stack gap-sm">
          <Link href="/forgot-password" className="btn btn-primary">
            Change my password
          </Link>
          <Link href="/signin" className="btn">
            Sign in
          </Link>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Secure your account" subtitle="Didn't sign in on that device? Lock it out now.">
      <div className="verify-hero" aria-hidden="true">
        <ShieldAlert size={28} />
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
        <li>Signs your account out on every device and browser (this one too).</li>
        <li>Forgets devices you trusted for 2-step sign-in.</li>
        <li>Emails you a link to choose a new password.</li>
      </ul>
      <button ref={buttonRef} type="button" className="btn btn-primary" onClick={() => void go()} disabled={!token || phase === "working"} data-testid="secure-account-go">
        {phase === "working" ? "Securing…" : "Sign out everywhere and reset my password"}
      </button>
      {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      <Link href="/app" className="small auth-inline-link">
        It was me — never mind
      </Link>
    </AuthCard>
  );
}
