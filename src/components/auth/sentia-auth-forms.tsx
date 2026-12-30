"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Eye, EyeOff, Fingerprint, ScanFace } from "lucide-react";
import { safeNextPath } from "@/lib/auth-helpers";
import {
  AccountError,
  currentBiometricLabel,
  devicePasskeyId,
  isPasskeyCancel,
  isTwoStepNeeded,
  looksLikeEmail,
  markPasskeyOffered,
  passwordError,
  passwordStrength,
  platformPasskeyAvailable,
  registerPasskey,
  signInWithPasskey,
  signInWithPassword,
  signUpWithPassword,
  type PublicAccount,
  type TwoStepNeeded,
  type VerificationNeeded,
} from "@/lib/sentia-accounts";
import { passkeyNudgeDue, snoozePasskeyNudge } from "@/lib/account-security";
import { TwoStepStep } from "./two-step";
import { AuthCard, FormMessage } from "./auth-card";
import { OrDivider, SocialSignIn } from "./social-sign-in";
import { VerifyEmailStep } from "./sentia-verify";
import { LIMITS } from "@/lib/validation";
import { trackSignup } from "@/lib/analytics";

export function nextFromLocation(): string {
  if (typeof window === "undefined") return "/app";
  return safeNextPath(new URLSearchParams(window.location.search).get("next"));
}

export function messageOf(e: unknown, fallback = "Something went wrong. Please try again."): string {
  return e instanceof AccountError ? e.message : fallback;
}

/** Is a platform authenticator (Face ID / Touch ID / fingerprint / Windows Hello) usable here? */
export function usePlatformPasskey(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let alive = true;
    void platformPasskeyAvailable().then((ok) => alive && setAvailable(ok));
    return () => {
      alive = false;
    };
  }, []);
  return available;
}

function BiometricIcon({ apple }: { apple: boolean }) {
  return apple ? <ScanFace size={18} aria-hidden="true" /> : <Fingerprint size={18} aria-hidden="true" />;
}

// ---- shared fields ---------------------------------------------------------------------------

export function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  error,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: "current-password" | "new-password";
  error?: string | null;
  describedBy?: string;
}) {
  const [shown, setShown] = useState(false);
  const errorId = `${id}-error`;
  const describe = [describedBy, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-wrap">
        <input
          id={id}
          className="input"
          type={shown ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          required
          maxLength={LIMITS.passwordMax}
          aria-invalid={error ? true : undefined}
          aria-describedby={describe}
          spellCheck={false}
          autoCapitalize="none"
        />
        <button type="button" className="password-toggle" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide password" : "Show password"} aria-pressed={shown} aria-controls={id}>
          {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
      {error ? (
        <span id={errorId} className="form-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function RememberMe({ checked, onChange, id }: { checked: boolean; onChange: (v: boolean) => void; id: string }) {
  return (
    <label className="check-row remember-row" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={`${id}-hint`} />
      <span>
        Remember me
        <span id={`${id}-hint`} className="small muted remember-hint">
          {checked ? "Stay signed in on this device for 30 days." : "Sign out when you close this tab (or after 12 hours)."}
        </span>
      </span>
    </label>
  );
}

// ---- "Sign in faster next time — add a passkey" after a non-passkey sign-in (Dec 30, 2026) ----------
// Shown when this device can make a passkey and the account has none here. "Not now" snoozes it for
// 30 days on this device.

export function PasskeyOffer({ account, onDone }: { account: PublicAccount; onDone: () => void }) {
  const label = currentBiometricLabel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    addRef.current?.focus();
  }, []);
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await registerPasskey(deviceName());
      markPasskeyOffered(account.id);
      onDone();
    } catch (e) {
      // Already a passkey for this account on this device (e.g. synced from another Apple device): nothing to add.
      if ((e as { name?: string } | null)?.name === "InvalidStateError") {
        snoozePasskeyNudge(account.id, Date.now(), 365);
        onDone();
        return;
      }
      if (!isPasskeyCancel(e)) setError(messageOf(e, `Couldn't add a passkey. You can try again later in Settings → Security.`));
      setBusy(false);
    }
  };
  return (
    <AuthCard title="Sign in faster next time — add a passkey" subtitle={`Next time, just use ${label.name}. No password to type.`}>
      <div className="passkey-nudge" data-testid="passkey-nudge" role="group" aria-label="Add a passkey">
        <p className="small muted" style={{ margin: 0 }}>
          Your fingerprint or face never leaves this device. Sentia only stores a passkey&apos;s public key. Manage passkeys anytime in Settings → Security.
        </p>
        <div className="stack gap-sm">
          <button ref={addRef} type="button" className="btn btn-primary" onClick={() => void turnOn()} disabled={busy}>
            <BiometricIcon apple={label.apple} /> {busy ? "Waiting for your device…" : "Add a passkey"}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              markPasskeyOffered(account.id);
              snoozePasskeyNudge(account.id);
              onDone();
            }}
            disabled={busy}
          >
            Not now
          </button>
        </div>
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      </div>
    </AuthCard>
  );
}

export function deviceName(): string {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Android/.test(ua)) return "Android device";
  if (/Windows/.test(ua)) return "Windows PC";
  return "This device";
}

/** After a non-passkey sign-in: offer a passkey (unless snoozed on this device), then go on to the app. */
export function useAfterSignIn(passkeyReady: boolean) {
  const router = useRouter();
  const [offerFor, setOfferFor] = useState<PublicAccount | null>(null);
  const go = () => router.replace(nextFromLocation());
  const finish = (account: PublicAccount) => {
    if (passkeyNudgeDue(account, { supported: passkeyReady, devicePasskeyId: devicePasskeyId(account.id) })) setOfferFor(account);
    else go();
  };
  return { offerFor, finish, go };
}

// ---- Sign in ---------------------------------------------------------------------------------

export function SentiaSignInForm() {
  const ids = useId();
  const passkeyReady = usePlatformPasskey();
  const label = currentBiometricLabel();
  const { offerFor, finish, go } = useAfterSignIn(passkeyReady);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Remembered by default: a phone that forgets the session on close makes the account look lost.
  const [remember, setRemember] = useState(true);
  const rememberRef = useRef(remember);
  useEffect(() => {
    rememberRef.current = remember;
  }, [remember]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<VerificationNeeded | null>(null);
  const [twoStep, setTwoStep] = useState<TwoStepNeeded | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  if (offerFor) return <PasskeyOffer account={offerFor} onDone={go} />;
  if (twoStep) {
    return (
      <TwoStepStep
        challenge={twoStep}
        onSignedIn={(account, recoveryLeft) => {
          if (typeof recoveryLeft === "number") {
            try {
              sessionStorage.setItem("sentia.recovery-left", String(recoveryLeft));
            } catch {
              // ignore
            }
          }
          finish(account);
        }}
        onStartOver={() => {
          setTwoStep(null);
          setBusy(false);
          setPassword("");
        }}
      />
    );
  }
  if (verify) {
    return (
      <VerifyEmailStep
        email={verify.email}
        remember={remember}
        notice={verify.emailSent ? `We sent a new 6-digit code to ${verify.email}.` : "Your email isn't confirmed yet. Enter the 6-digit code we emailed you, or send a new one."}
        sendError={verify.sendError}
        onVerified={finish}
        onStartOver={() => {
          setVerify(null);
          setBusy(false);
          setPassword("");
        }}
        startOverLabel="Use a different account"
      />
    );
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!looksLikeEmail(email)) {
      setError("Enter the email address you signed up with.");
      emailRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await signInWithPassword({ email: email.trim(), password, remember });
      if (isTwoStepNeeded(result)) setTwoStep(result);
      else if ("needsVerification" in result) setVerify(result);
      else finish(result);
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  const passkey = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInWithPasskey(remember);
      go();
    } catch (e) {
      if (!isPasskeyCancel(e)) setError(messageOf(e, `${label.name} sign-in didn't work. Try again, or use your password.`));
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title="Sign in"
      subtitle="Your practice portfolio saves to your account automatically."
      footer={
        <>
          New to Sentia? <Link href="/signup">Create an account</Link> · <Link href="/app">Keep using it without an account</Link>
        </>
      }
    >
      <SocialSignIn remember={() => rememberRef.current} onSignedIn={(a, isNew, provider) => { if (isNew) trackSignup(provider); finish(a); }} onError={setError} disabled={busy} />
      {passkeyReady ? (
        <button type="button" className="btn btn-block biometric-btn" onClick={() => void passkey()} disabled={busy}>
          <BiometricIcon apple={label.apple} /> {label.signIn}
        </button>
      ) : null}
      <OrDivider />
      <form className="stack gap-md" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={`${ids}-email`}>Email</label>
          <input
            ref={emailRef}
            id={`${ids}-email`}
            className="input"
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={LIMITS.emailMax}
          />
        </div>
        <PasswordField id={`${ids}-password`} label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
        <RememberMe id={`${ids}-remember`} checked={remember} onChange={setRemember} />
        <Link href="/forgot-password" className="small auth-inline-link">
          Forgot password?
        </Link>
        <button type="submit" className="btn btn-primary" disabled={busy || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      </form>
    </AuthCard>
  );
}

// ---- Create account ------------------------------------------------------------------------------

export function SentiaSignUpForm() {
  const ids = useId();
  const passkeyReady = usePlatformPasskey();
  const { offerFor, finish, go } = useAfterSignIn(passkeyReady);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [remember, setRemember] = useState(true);
  const rememberRef = useRef(remember);
  useEffect(() => {
    rememberRef.current = remember;
  }, [remember]);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<VerificationNeeded | null>(null);

  if (offerFor) return <PasskeyOffer account={offerFor} onDone={go} />;
  if (verify) {
    return (
      <VerifyEmailStep
        email={verify.email}
        remember={remember}
        notice={`We sent a 6-digit code and a confirmation link to ${verify.email}.`}
        sendError={verify.sendError}
        onVerified={finish}
        onStartOver={() => {
          setVerify(null);
          setBusy(false);
          setSubmitted(false);
          setPassword("");
          setConfirm("");
        }}
        startOverLabel="Wrong email? Start over"
      />
    );
  }

  const strength = passwordStrength(password);
  const emailError = submitted && !looksLikeEmail(email) ? "Enter a valid email address." : null;
  const pwError = submitted || password.length >= 8 ? (password ? passwordError(password, email) : submitted ? "Choose a password." : null) : null;
  const confirmError = (submitted || confirm.length >= password.length) && confirm && confirm !== password ? "Passwords don't match." : submitted && !confirm ? "Type your password again." : null;
  const termsError = submitted && !accepted ? "Please agree to the Terms of Service and Privacy Policy to continue." : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    setError(null);
    if (!looksLikeEmail(email) || passwordError(password, email) || confirm !== password || !accepted) {
      const first = document.querySelector<HTMLElement>("[aria-invalid='true']");
      first?.focus();
      return;
    }
    setBusy(true);
    try {
      setVerify(await signUpWithPassword({ email: email.trim(), password, name: name.trim(), remember }));
      trackSignup("email");
    } catch (e) {
      setError(messageOf(e));
      setBusy(false);
    }
  };

  const strengthId = `${ids}-strength`;
  return (
    <AuthCard
      title="Create your account"
      subtitle="Free. Your practice progress saves automatically and follows you to any device."
      footer={
        <>
          Already have an account? <Link href="/signin">Sign in</Link> · <Link href="/app">Keep using it without an account</Link>
        </>
      }
    >
      <SocialSignIn remember={() => rememberRef.current} onSignedIn={(a, isNew, provider) => { if (isNew) trackSignup(provider); finish(a); }} onError={setError} disabled={busy} />
      <OrDivider />
      <form className="stack gap-md" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={`${ids}-name`}>
            Name <span className="muted">(optional)</span>
          </label>
          <input id={`${ids}-name`} className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.accountNameMax} />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-email`}>Email</label>
          <input
            id={`${ids}-email`}
            className="input"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            maxLength={LIMITS.emailMax}
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? `${ids}-email-error` : undefined}
          />
          {emailError ? (
            <span id={`${ids}-email-error`} className="form-error">
              {emailError}
            </span>
          ) : null}
        </div>
        <PasswordField id={`${ids}-password`} label="Password" value={password} onChange={setPassword} autoComplete="new-password" error={pwError} describedBy={strengthId} />
        <div id={strengthId} className="strength" aria-live="polite">
          <span className="strength-bar" data-score={strength.score} aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span className="small muted">{password ? `Strength: ${strength.label}. ` : ""}At least 8 characters; a longer phrase is stronger.</span>
        </div>
        <PasswordField id={`${ids}-confirm`} label="Confirm password" value={confirm} onChange={setConfirm} autoComplete="new-password" error={confirmError} />
        <RememberMe id={`${ids}-remember`} checked={remember} onChange={setRemember} />
        <div className="field">
          <label className="check-row" htmlFor={`${ids}-terms`}>
            <input
              id={`${ids}-terms`}
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              required
              aria-invalid={termsError ? true : undefined}
              aria-describedby={termsError ? `${ids}-terms-error` : undefined}
            />
            <span>
              I agree to the{" "}
              <Link href="/terms" target="_blank" rel="noopener">
                Terms of Service
              </Link>{" "}
              and{" "}
              <Link href="/privacy" target="_blank" rel="noopener">
                Privacy Policy
              </Link>
              .
            </span>
          </label>
          {termsError ? (
            <span id={`${ids}-terms-error`} className="form-error">
              {termsError}
            </span>
          ) : null}
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Creating your account…" : "Create account"}
        </button>
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
        <p className="small muted" style={{ margin: 0 }}>
          We&apos;ll email you a code to confirm it&apos;s really your address. Anything you&apos;ve already practiced on this device comes with you into the new account.
        </p>
      </form>
    </AuthCard>
  );
}
