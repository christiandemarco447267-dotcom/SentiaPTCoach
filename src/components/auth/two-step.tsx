"use client";

// 2-step sign-in screen (Dec 30, 2026): after a correct password on an account with 2-step on,
// enter the 6-digit code we emailed (paste / autofill submits by itself), or a recovery code.
// "Trust this device for 30 days" skips the code here next time.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { AccountError, verifyTwoStep, type PublicAccount, type TwoStepNeeded } from "@/lib/sentia-accounts";
import { cleanRecovery, resendTwoStep } from "@/lib/account-security";
import { AuthCard, FormMessage } from "./auth-card";
import { CodeField, ResendButton } from "./sentia-verify";
import { LIMITS } from "@/lib/validation";

export function TwoStepStep({ challenge, onSignedIn, onStartOver }: { challenge: TwoStepNeeded; onSignedIn: (account: PublicAccount, recoveryLeft?: number) => void; onStartOver: () => void }) {
  const ids = useId();
  const [mode, setMode] = useState<"code" | "recovery">("code");
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState("");
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(challenge.sendError ?? null);
  const [info, setInfo] = useState<string | null>(null);
  const [readyAt, setReadyAt] = useState(() => Date.now() + Math.max(0, challenge.resendAfter) * 1000);
  const [expired, setExpired] = useState(false);
  const lastTried = useRef("");
  const recoveryRef = useRef<HTMLInputElement>(null);

  const submit = useCallback(
    async (input: { code?: string; recovery?: string }) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      setInfo(null);
      try {
        const { account, recoveryLeft } = await verifyTwoStep({ ticket: challenge.ticket, trust, ...input });
        onSignedIn(account, recoveryLeft);
      } catch (e) {
        const body = e instanceof AccountError ? e.body : null;
        if (body?.restart) setExpired(true);
        setError(e instanceof AccountError ? e.message : "That didn't work. Please try again.");
        setBusy(false);
      }
    },
    [busy, challenge.ticket, onSignedIn, trust],
  );

  // Paste or autofill of all 6 digits submits right away (once per code).
  useEffect(() => {
    if (mode === "code" && code.length === 6 && code !== lastTried.current) {
      lastTried.current = code;
      const t = window.setTimeout(() => void submit({ code }), 0);
      return () => window.clearTimeout(t);
    }
  }, [code, mode, submit]);

  useEffect(() => {
    if (mode === "recovery") recoveryRef.current?.focus();
  }, [mode]);

  const resend = async () => {
    setError(null);
    setInfo(null);
    try {
      const r = await resendTwoStep(challenge.ticket);
      setReadyAt(Date.now() + r.resendAfter * 1000);
      setCode("");
      lastTried.current = "";
      setInfo(`A new code is on its way to ${challenge.email}. It replaces the earlier one.`);
    } catch (e) {
      const body = e instanceof AccountError ? e.body : null;
      if (typeof body?.retryAfter === "number") setReadyAt(Date.now() + body.retryAfter * 1000);
      if (body?.restart) setExpired(true);
      setError(e instanceof AccountError ? e.message : "We couldn't send a new code. Please try again.");
    }
  };

  if (expired) {
    return (
      <AuthCard title="Sign-in timed out" subtitle="For your security, the code step lasts 10 minutes.">
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
        <button type="button" className="btn btn-primary" onClick={onStartOver} autoFocus>
          Sign in again
        </button>
      </AuthCard>
    );
  }

  const trustRow = (
    <label className="check-row" htmlFor={`${ids}-trust`}>
      <input id={`${ids}-trust`} type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} aria-describedby={`${ids}-trust-hint`} />
      <span>
        Trust this device for 30 days
        <span id={`${ids}-trust-hint`} className="small muted remember-hint">
          Skip the code on this browser. Don&apos;t use on a shared computer.
        </span>
      </span>
    </label>
  );

  return (
    <AuthCard title="Enter your sign-in code" subtitle="2-step sign-in is on for this account.">
      <div className="verify-hero" aria-hidden="true">
        <ShieldCheck size={28} />
      </div>
      {mode === "code" ? (
        <form
          className="stack gap-md"
          noValidate
          data-testid="two-step-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length !== 6) {
              setError("Enter all 6 digits.");
              return;
            }
            lastTried.current = code;
            void submit({ code });
          }}
        >
          <p className="muted" style={{ margin: 0 }}>
            {challenge.emailSent ? `We emailed a 6-digit code to ${challenge.email}.` : `Tap Resend to email a code to ${challenge.email}.`}
          </p>
          <CodeField id={`${ids}-code`} value={code} onChange={setCode} error={error} disabled={busy} autoFocus hint="Check spam or Junk if it's not there. The code expires 10 minutes after it was sent." />
          {trustRow}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Checking…" : "Sign in"}
          </button>
          <div className="row between wrap gap-sm">
            <ResendButton readyAt={readyAt} onResend={() => void resend()} disabled={busy} />
            {challenge.recoveryAvailable ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setMode("recovery");
                  setError(null);
                  setInfo(null);
                }}
                disabled={busy}
              >
                <KeyRound size={14} aria-hidden="true" /> Use a recovery code
              </button>
            ) : null}
          </div>
          {info ? <FormMessage tone="ok">{info}</FormMessage> : null}
        </form>
      ) : (
        <form
          className="stack gap-md"
          noValidate
          data-testid="two-step-recovery-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (recovery.replace("-", "").length !== 8) {
              setError("Recovery codes look like abcd-2345 (8 letters and numbers).");
              return;
            }
            void submit({ recovery });
          }}
        >
          <div className="field">
            <label htmlFor={`${ids}-recovery`}>Recovery code</label>
            <input
              ref={recoveryRef}
              id={`${ids}-recovery`}
              className="input code-input"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="abcd-2345"
              maxLength={LIMITS.recoveryCodeMax}
              value={recovery}
              onChange={(e) => setRecovery(cleanRecovery(e.target.value))}
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${ids}-recovery-error` : `${ids}-recovery-hint`}
            />
            {error ? (
              <span id={`${ids}-recovery-error`} className="form-error" role="alert">
                {error}
              </span>
            ) : (
              <span id={`${ids}-recovery-hint`} className="small muted">
                One of the 10 codes you saved when you turned on 2-step. Each works once.
              </span>
            )}
          </div>
          {trustRow}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Checking…" : "Sign in"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setMode("code");
              setError(null);
            }}
            disabled={busy}
          >
            Use the emailed code instead
          </button>
        </form>
      )}
      <button type="button" className="btn btn-sm auth-inline-link" onClick={onStartOver} disabled={busy}>
        Use a different account
      </button>
    </AuthCard>
  );
}
