"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { friendlyAuthError } from "@/lib/auth-helpers";
import { useAuth } from "@/lib/auth";
import { getRecapStatus, setRecapEnabled, type RecapStatus } from "@/lib/weekly-recap";
import { Panel } from "./ui";

/**
 * "Weekly recap email": opt-in (off until the member turns it on), signed-in Sentia accounts with a
 * confirmed email only. The email goes out Saturday mornings; each one has a one-click unsubscribe.
 */
export function RecapEmailSettings() {
  const { provider, signedIn, account } = useAuth();
  const active = provider === "sentia" && signedIn && Boolean(account);
  const [status, setStatus] = useState<RecapStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!active) return;
    const ctrl = new AbortController();
    getRecapStatus(ctrl.signal).then(setStatus, (err) => {
      if (!ctrl.signal.aborted) setMsg({ tone: "error", text: friendlyAuthError(err, "Couldn't load your email settings. Check your connection.") });
    });
    return () => ctrl.abort();
  }, [active]);

  if (!active) return null;

  const verified = account?.emailVerified !== false;
  const disabled = busy || !status || (!status.enabled && !status.eligible);
  const toggle = async () => {
    if (!status) return;
    setBusy(true);
    setMsg(null);
    try {
      const next = await setRecapEnabled(!status.enabled);
      setStatus(next);
      setMsg({ tone: "ok", text: next.enabled ? `You're in. Your first recap arrives Saturday morning at ${next.email ?? "your email"}.` : "Weekly recap email is off." });
    } catch (err) {
      setMsg({ tone: "error", text: friendlyAuthError(err, err instanceof Error ? err.message : "Something went wrong.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="stack gap-md recap-email-panel">
      <div className="row between gap-md">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm">
            <Mail size={18} /> <strong>Weekly recap email</strong>
            {busy ? (
              <span className="small dim" role="status">
                Saving…
              </span>
            ) : null}
          </span>
          <span className="small muted">
            A short email every Saturday morning: your trades, portfolio value, your week vs the S&amp;P 500, your Discipline Score change and one coaching tip. Off unless you turn it on; unsubscribe in one click from any recap.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={status?.enabled === true}
          aria-label="Weekly recap email"
          className="switch"
          disabled={disabled}
          onClick={() => void toggle()}
        />
      </div>
      {status && !status.enabled && !status.eligible ? (
        <span className="small dim">{status.reason ?? (verified ? "Weekly recaps aren't available right now." : "Confirm your email first to get the weekly recap.")}</span>
      ) : null}
      {msg ? (
        <span className={msg.tone === "ok" ? "form-ok" : "form-error"} role="status">
          {msg.text}
        </span>
      ) : null}
      <span className="small dim">Practice numbers only, not investment advice.</span>
    </Panel>
  );
}
