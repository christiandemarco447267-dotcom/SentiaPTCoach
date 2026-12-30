"use client";

// Settings → Security (Dec 30, 2026): a simple checkup, passkeys (rename / remove / add here),
// 2-step sign-in with recovery codes, new-sign-in alert emails, and signed-in devices.

import "./security.css";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Bell, Check, Copy, Download, Fingerprint, KeyRound, Laptop, LogOut, Pencil, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import {
  AccountError,
  currentBiometricLabel,
  devicePasskeyId,
  isPasskeyCancel,
  registerPasskey,
  removePasskey,
  signOutOtherDevices,
  updateAccount,
  type PublicAccount,
} from "@/lib/sentia-accounts";
import {
  disableTwoStep,
  enableTwoStep,
  getSecurity,
  listDeviceSessions,
  newRecoveryCodes,
  relativeTime,
  renamePasskeyApi,
  securityCheckup,
  setSignInAlerts,
  signOutDevice,
  type DeviceSession,
  type SecuritySettings,
} from "@/lib/account-security";
import { Panel } from "../ui";
import { LIMITS } from "@/lib/validation";
import { deviceName, PasswordField, usePlatformPasskey } from "./sentia-auth-forms";

type Msg = { tone: "ok" | "error"; text: string } | null;
const msgOf = (e: unknown, fallback = "That didn't work. Please try again.") => (e instanceof AccountError ? e.message : fallback);
const dateOf = (iso?: string) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

function Note({ msg }: { msg: Msg }) {
  if (!msg || !msg.text) return null;
  return (
    <span className={msg.tone === "ok" ? "form-ok" : "form-error"} role={msg.tone === "error" ? "alert" : "status"}>
      {msg.text}
    </span>
  );
}

/** Settings → Security. Only for signed-in Sentia accounts. */
export function SecuritySection() {
  const { account } = useAuth();
  const [settings, setSettings] = useState<SecuritySettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    getSecurity()
      .then(setSettings)
      .catch((e: unknown) => setLoadError(msgOf(e, "Couldn't load your security settings.")));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!account) return null;
  const checkup = securityCheckup(account, settings);
  return (
    <section className="stack gap-md" id="security" aria-labelledby="security-title" data-testid="settings-security" style={{ scrollMarginTop: 80 }}>
      <div className="stack" style={{ gap: 2 }}>
        <h2 id="security-title" style={{ fontSize: "1.25rem", margin: 0 }}>
          Security
        </h2>
        <span className="small muted">Ways to sign in, extra checks, and where you&apos;re signed in.</span>
      </div>
      <Panel className="stack gap-sm" testId="security-checkup">
        <span className="row gap-sm">
          <ShieldCheck size={18} aria-hidden="true" /> <strong>Security checkup</strong>
          <span className="pill pill-compact" aria-label={`${checkup.done} of ${checkup.total} done`}>
            {checkup.done}/{checkup.total}
          </span>
        </span>
        <ul className="sec-checklist">
          <CheckItem ok={checkup.passkey} label="Passkey" hint={checkup.passkey ? "Sign in with Face ID, Touch ID or your device PIN." : "Add one below to sign in without a password."} />
          {checkup.twoStep !== null ? <CheckItem ok={checkup.twoStep} label="2-step sign-in" hint={checkup.twoStep ? "Password sign-ins also need a code from your email." : "Optional: ask for an emailed code after your password."} /> : null}
          <CheckItem ok={checkup.alerts} label="New sign-in alerts" hint={checkup.alerts ? "We email you when a new device signs in." : "Turn on to hear about sign-ins from new devices."} />
        </ul>
        {loadError ? (
          <span className="row wrap gap-sm">
            <span className="form-error" role="alert">
              {loadError}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setLoadError(null);
                load();
              }}
            >
              Try again
            </button>
          </span>
        ) : null}
      </Panel>
      <PasskeysPanel account={account} />
      {settings ? <TwoStepPanel settings={settings} onChange={setSettings} /> : null}
      {settings ? <AlertsPanel settings={settings} onChange={setSettings} /> : null}
      <DevicesPanel />
    </section>
  );
}

function CheckItem({ ok, label, hint }: { ok: boolean; label: string; hint: string }) {
  return (
    <li className="sec-check" data-ok={ok}>
      <span className="sec-check-mark" aria-hidden="true">
        {ok ? <Check size={14} /> : null}
      </span>
      <span className="stack" style={{ gap: 0 }}>
        <span>
          {label} <span className="sr-only">{ok ? "(on)" : "(off)"}</span>
        </span>
        <span className="small muted">{hint}</span>
      </span>
    </li>
  );
}

// ---- passkeys -----------------------------------------------------------------------------------

function PasskeysPanel({ account }: { account: PublicAccount }) {
  const supported = usePlatformPasskey();
  const label = currentBiometricLabel();
  const mine = devicePasskeyId(account.id);
  const onThisDevice = Boolean(mine && account.passkeys.some((p) => p.id === mine));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const ids = useId();

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      if (text) setMsg({ tone: "ok", text });
    } catch (e) {
      if (!isPasskeyCancel(e)) setMsg({ tone: "error", text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };

  const onlyMethod = !account.hasPassword && account.providers.length === 0 && account.passkeys.length === 1;

  return (
    <Panel className="stack gap-md" testId="security-passkeys">
      <span className="row gap-sm">
        <KeyRound size={18} aria-hidden="true" /> <strong>Passkeys</strong>
      </span>
      {account.passkeys.length ? (
        <ul className="passkey-list">
          {account.passkeys.map((p) => (
            <li key={p.id} className="sec-row" data-testid="passkey-row">
              {editing === p.id ? (
                <form
                  className="row wrap gap-sm"
                  style={{ flex: 1 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      updateAccount(await renamePasskeyApi(p.id, name));
                      setEditing(null);
                      return "Passkey renamed.";
                    });
                  }}
                >
                  <label className="sr-only" htmlFor={`${ids}-name-${p.id}`}>
                    New name for {p.name}
                  </label>
                  <input id={`${ids}-name-${p.id}`} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.passkeyNameMax} autoFocus style={{ flex: 1, minWidth: 140 }} />
                  <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !name.trim()}>
                    Save
                  </button>
                  <button type="button" className="btn btn-sm" onClick={() => setEditing(null)} disabled={busy}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                    <span>
                      <strong>{p.name}</strong>
                      {p.id === mine ? <span className="pill pill-compact sec-this">This device</span> : null}
                    </span>
                    <span className="small muted">
                      Added {dateOf(p.createdAt)} · {p.lastUsedAt ? `Last used ${relativeTime(p.lastUsedAt)}` : "Not used yet"}
                    </span>
                  </span>
                  <span className="row gap-sm">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditing(p.id);
                        setName(p.name);
                      }}
                      disabled={busy}
                      aria-label={`Rename passkey ${p.name}`}
                    >
                      <Pencil size={14} aria-hidden="true" /> Rename
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void run(async () => {
                          if (!confirm(`Remove the passkey “${p.name}”? You won't be able to sign in with it anymore.`)) return null;
                          await removePasskey(p.id);
                          return "Passkey removed.";
                        })
                      }
                      disabled={busy || onlyMethod}
                      aria-label={`Remove passkey ${p.name}`}
                      title={onlyMethod ? "This is your only way to sign in" : undefined}
                    >
                      <Trash2 size={14} aria-hidden="true" /> Remove
                    </button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <span className="small muted">No passkeys yet. A passkey lets you sign in with Face ID, Touch ID, a fingerprint or your device PIN — nothing to type or forget.</span>
      )}
      {onlyMethod ? <span className="small muted">This passkey is your only way to sign in, so it can&apos;t be removed. Add another passkey first.</span> : null}
      {supported && !onThisDevice ? (
        <button
          type="button"
          className="btn btn-primary"
          data-testid="add-passkey"
          onClick={() =>
            void run(async () => {
              await registerPasskey(deviceName());
              return `Passkey added. Next time, tap “${label.signIn}”.`;
            })
          }
          disabled={busy}
        >
          <Fingerprint size={16} aria-hidden="true" /> {busy ? "Waiting for your device…" : "Add a passkey on this device"}
        </button>
      ) : null}
      <Note msg={msg} />
    </Panel>
  );
}

// ---- 2-step -------------------------------------------------------------------------------------

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = `Sentia recovery codes (each works once)\n\n${codes.join("\n")}\n\nKeep these somewhere safe. Use one if you can't get your sign-in code by email.`;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="stack gap-sm sec-codes" data-testid="recovery-codes" ref={ref} tabIndex={-1} aria-labelledby="recovery-title">
      <strong id="recovery-title">Save your recovery codes</strong>
      <span className="small">If you can&apos;t get the email code, each of these signs you in once. This is the only time we show them.</span>
      <ol className="sec-code-grid">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <span className="row wrap gap-sm">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          <Copy size={14} aria-hidden="true" /> {copied ? "Copied" : "Copy"}
        </button>
        <a className="btn btn-sm" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text)}`} download="sentia-recovery-codes.txt">
          <Download size={14} aria-hidden="true" /> Download
        </a>
        <button type="button" className="btn btn-sm btn-primary" onClick={onDone}>
          I saved them
        </button>
      </span>
      <span className="sr-only" role="status">
        {copied ? "Recovery codes copied." : ""}
      </span>
    </div>
  );
}

function TwoStepPanel({ settings, onChange }: { settings: SecuritySettings; onChange: (s: SecuritySettings) => void }) {
  const ids = useId();
  const [ask, setAsk] = useState<null | "on" | "off" | "codes">(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [lowFromSignIn] = useState<number | null>(() => {
    try {
      const v = sessionStorage.getItem("sentia.recovery-left");
      return v === null ? null : Number(v);
    } catch {
      return null;
    }
  });

  if (!settings.canTwoStep) {
    return (
      <Panel className="stack gap-sm" testId="security-2step">
        <span className="row gap-sm">
          <Smartphone size={18} aria-hidden="true" /> <strong>2-step sign-in</strong>
        </span>
        <span className="small muted">Your account signs in with a passkey or Google/Apple, which already check two things. 2-step sign-in is for password sign-ins.</span>
      </Panel>
    );
  }

  const confirmPw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      if (ask === "off") {
        await disableTwoStep(password);
        onChange({ ...settings, twoStep: false, recoveryLeft: 0 });
        setMsg({ tone: "ok", text: "2-step sign-in is off. Trusted devices were forgotten." });
      } else {
        const r = ask === "on" ? await enableTwoStep(password) : await newRecoveryCodes(password);
        setCodes(r.recoveryCodes);
        onChange({ ...settings, twoStep: true, recoveryLeft: r.recoveryCodes.length });
        try {
          sessionStorage.removeItem("sentia.recovery-left");
        } catch {
          // ignore
        }
      }
      setAsk(null);
      setPassword("");
    } catch (err) {
      setMsg({ tone: "error", text: msgOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const low = settings.twoStep && settings.recoveryLeft <= 3;
  return (
    <Panel className="stack gap-md" testId="security-2step">
      <div className="row between wrap gap-sm">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm">
            <Smartphone size={18} aria-hidden="true" /> <strong id={`${ids}-label`}>2-step sign-in</strong>
          </span>
          <span className="small muted" id={`${ids}-hint`}>
            After your password, enter a 6-digit code we email you. Passkey sign-ins skip it. You can trust a device for 30 days.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.twoStep}
          aria-labelledby={`${ids}-label`}
          aria-describedby={`${ids}-hint`}
          className="switch"
          data-testid="two-step-switch"
          disabled={busy || ask !== null || codes !== null}
          onClick={() => {
            setMsg(null);
            setAsk(settings.twoStep ? "off" : "on");
          }}
        />
      </div>
      {ask ? (
        <form className="stack gap-sm sec-reauth" onSubmit={(e) => void confirmPw(e)} noValidate>
          <span className="small">{ask === "on" ? "Confirm your password to turn on 2-step sign-in." : ask === "off" ? "Confirm your password to turn off 2-step sign-in." : "Confirm your password to make new recovery codes. Your old codes stop working."}</span>
          <PasswordField id={`${ids}-pw`} label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
          <span className="row wrap gap-sm">
            <button type="submit" className="btn btn-sm btn-primary" disabled={busy || !password}>
              {busy ? "Checking…" : ask === "on" ? "Turn on" : ask === "off" ? "Turn off" : "Make new codes"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setAsk(null);
                setPassword("");
                setMsg(null);
              }}
              disabled={busy}
            >
              Cancel
            </button>
          </span>
        </form>
      ) : null}
      {codes ? (
        <RecoveryCodes
          codes={codes}
          onDone={() => {
            setCodes(null);
            setMsg({ tone: "ok", text: "2-step sign-in is on. Next time you sign in with your password on a new device, we'll email you a code." });
          }}
        />
      ) : null}
      {settings.twoStep && !codes && !ask ? (
        <span className="row between wrap gap-sm">
          <span className={low ? "small form-error" : "small muted"} data-testid="recovery-left">
            {settings.recoveryLeft} recovery code{settings.recoveryLeft === 1 ? "" : "s"} left{low ? " — make new ones soon." : "."}
            {lowFromSignIn !== null && !low ? " (You just used one to sign in.)" : ""}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setAsk("codes")} disabled={busy}>
            New recovery codes
          </button>
        </span>
      ) : null}
      <Note msg={msg} />
    </Panel>
  );
}

// ---- alerts -------------------------------------------------------------------------------------

function AlertsPanel({ settings, onChange }: { settings: SecuritySettings; onChange: (s: SecuritySettings) => void }) {
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const toggle = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await setSignInAlerts(!settings.alerts);
      onChange({ ...settings, alerts: r.alerts });
    } catch (e) {
      setMsg({ tone: "error", text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel className="stack gap-sm" testId="security-alerts">
      <div className="row between wrap gap-sm">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm">
            <Bell size={18} aria-hidden="true" /> <strong id={`${ids}-label`}>New sign-in alerts</strong>
          </span>
          <span className="small muted" id={`${ids}-hint`}>
            Email me when my account signs in on a device or browser it hasn&apos;t used before, with a link to secure the account. On by default.
          </span>
        </span>
        <button type="button" role="switch" aria-checked={settings.alerts} aria-labelledby={`${ids}-label`} aria-describedby={`${ids}-hint`} className="switch" data-testid="alerts-switch" disabled={busy} onClick={() => void toggle()} />
      </div>
      {busy ? (
        <span className="small muted" role="status">
          Saving…
        </span>
      ) : null}
      <Note msg={msg} />
    </Panel>
  );
}

// ---- signed-in devices ------------------------------------------------------------------------------

function DevicesPanel() {
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const load = useCallback(() => {
    listDeviceSessions()
      .then(setSessions)
      .catch((e: unknown) => setMsg({ tone: "error", text: msgOf(e, "Couldn't load your devices.") }));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg(null);
    try {
      setMsg({ tone: "ok", text: await fn() });
    } catch (e) {
      setMsg({ tone: "error", text: msgOf(e) });
    } finally {
      setBusy(false);
    }
  };
  const others = (sessions ?? []).filter((s) => !s.current).length;

  return (
    <Panel className="stack gap-md" testId="security-devices">
      <span className="row gap-sm">
        <Laptop size={18} aria-hidden="true" /> <strong>Signed-in devices</strong>
      </span>
      {sessions === null && !msg ? (
        <span className="small muted" role="status">
          Loading…
        </span>
      ) : null}
      {sessions ? (
        <ul className="passkey-list" aria-label="Signed-in devices">
          {sessions.map((s) => (
            <li key={s.id} className="sec-row" data-testid="device-row">
              <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                <span>
                  <strong>{s.label}</strong>
                  {s.current ? <span className="pill pill-compact sec-this">This device</span> : null}
                </span>
                <span className="small muted">
                  {s.place ? `Near ${s.place} (approx.) · ` : ""}
                  {s.current ? "Active now" : `Last active ${relativeTime(s.lastActive).replace("Active now", "just now")}`} · Signed in {dateOf(s.createdAt)}
                </span>
              </span>
              {!s.current ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  aria-label={`Sign out ${s.label}${s.place ? ` near ${s.place}` : ""}`}
                  onClick={() =>
                    void run(async () => {
                      setSessions(await signOutDevice(s.id));
                      return `Signed out ${s.label}.`;
                    })
                  }
                >
                  <LogOut size={14} aria-hidden="true" /> Sign out
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <span className="row wrap gap-sm">
        <button
          type="button"
          className="btn btn-sm"
          data-testid="sign-out-others"
          disabled={busy || sessions === null}
          onClick={() =>
            void run(async () => {
              if (!confirm("Sign out of Sentia on every other device and browser? You stay signed in here.")) return "";
              await signOutOtherDevices();
              setSessions(await listDeviceSessions());
              return "Signed out everywhere else.";
            }).then(() => setMsg((m) => (m?.text ? m : null)))
          }
        >
          <LogOut size={14} aria-hidden="true" /> Sign out everywhere else{others ? ` (${others})` : ""}
        </button>
        {msg?.tone === "error" ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setMsg(null);
              load();
            }}
            disabled={busy}
          >
            Try again
          </button>
        ) : null}
      </span>
      <span className="small muted">Places are estimated from the network and can be off (VPNs and mobile data often show another city). Devices signed in before Dec 30, 2026 appear after they next open Sentia; “Sign out everywhere else” covers them too.</span>
      <Note msg={msg} />
    </Panel>
  );
}
