"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Gift, Sparkles } from "lucide-react";
import { usePlan } from "@/lib/use-plan";
import { claimPendingReferral, savePendingReferral } from "@/lib/referrals";

/** /invite/?c=CODE — keeps the friend's code on this device until they sign up and choose Elite. */
export function InviteView() {
  const { signedIn, loading, purchasable } = usePlan();
  const [code, setCode] = useState<string | null | undefined>(undefined);
  const [status, setStatus] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("c");
    const t = setTimeout(() => setCode(savePendingReferral(raw)), 0);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!code || loading || !signedIn) return;
    let alive = true;
    void claimPendingReferral().then((r) => {
      if (!alive || !r) return;
      setStatus(r.ok ? { tone: "ok", text: "Invite added to your account. Your $5 comes off when you choose Elite." } : { tone: "error", text: r.message });
    });
    return () => {
      alive = false;
    };
  }, [code, loading, signedIn]);

  const next = encodeURIComponent("/pricing?plan=elite");
  return (
    <div className="stack gap-lg animate-in" style={{ paddingBottom: 32 }}>
      <section className="pricing-hero stack gap-sm">
        <span className="pill pill-primary" style={{ width: "fit-content", margin: "0 auto" }}>
          <Gift size={15} aria-hidden="true" /> Friend invite
        </span>
        <h1 className="display-xl">You&apos;re invited to Sentia</h1>
        <p className="muted">Practice investing with play money and a coach that helps you build a real process. It&apos;s free to start.</p>
      </section>
      <div className="panel stack gap-md" style={{ maxWidth: 520, margin: "0 auto", width: "100%" }} data-testid="invite-card">
        {code === undefined ? (
          <span className="small muted">Checking your invite…</span>
        ) : code === null ? (
          <span className="small muted">This invite link looks incomplete. Ask your friend to send it again, or start free below.</span>
        ) : (
          <>
            <strong className="row gap-sm">
              <Sparkles size={18} aria-hidden="true" /> $5 off your first month of Elite
            </strong>
            <span className="small muted">
              Elite is $14.99/month; with this invite your first month is <strong>$9.99</strong> (plus any tax), then $14.99/month until you cancel. For new
              subscribers. Invite code <strong>{code}</strong> is saved on this device.
            </span>
          </>
        )}
        {status ? (
          <span className={status.tone === "ok" ? "form-ok" : "form-error"} role="status">
            {status.text}
          </span>
        ) : null}
        <div className="row gap-sm wrap">
          {signedIn ? (
            purchasable ? (
              <Link href="/pricing?plan=elite" className="btn btn-primary">
                See Elite
              </Link>
            ) : null
          ) : (
            <>
              <Link href={`/signup?next=${next}`} className="btn btn-primary">
                Create a free account
              </Link>
              <Link href={`/signin?next=${next}`} className="btn">
                Sign in
              </Link>
            </>
          )}
          <Link href="/app" className="btn btn-ghost">
            Try it first
          </Link>
        </div>
        <span className="small dim">
          Play money only. Not investment advice. <Link href="/subscriptions#referrals">Invite terms</Link>
        </span>
      </div>
    </div>
  );
}
