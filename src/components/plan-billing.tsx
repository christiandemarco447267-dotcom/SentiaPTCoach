"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CreditCard, Sparkles } from "lucide-react";
import { BillingError, isStripeUrl, openBillingPortal, planLooksStale, refreshAccountPlan, syncAccountPlan } from "@/lib/billing-client";
import { PLANS } from "@/lib/plans";
import { usePlan } from "@/lib/use-plan";
import { ACCOUNTS_ENABLED } from "@/lib/account-provider";
import { Panel } from "./ui";
import { PlanPill } from "./plan-gate";

function formatDate(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

/** Settings → Plan & billing: the current plan, upgrade, and Stripe's billing portal. */
export function PlanBillingPanel() {
  const { plan, info, signedIn, purchasable, billing } = usePlan();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const handled = useRef(false);

  // Back from Stripe Checkout: the webhook may take a few seconds, so re-read the plan a few times.
  useEffect(() => {
    if (handled.current || typeof window === "undefined") return;
    const status = new URLSearchParams(window.location.search).get("billing");
    if (!status) return;
    handled.current = true;
    if (status === "returned") {
      // Back from Manage billing: a plan change or cancellation reaches Sentia a little later,
      // so quietly re-read the plan for about a minute and stop once it changes.
      let checks = 0;
      let first: string | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = async () => {
        checks += 1;
        const account = await (checks === 1 || checks % 5 === 0 ? syncAccountPlan() : refreshAccountPlan()).catch(() => null);
        const now = account ? JSON.stringify(account.billing ?? null) : null;
        if (first === null) first = now;
        else if (now !== null && now !== first) return;
        if (checks < 20) timer = setTimeout(() => void watch(), 3000);
      };
      void watch();
      return () => clearTimeout(timer);
    }
    if (status !== "success") return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Stripe's confirmation can take 20–30 seconds to reach Sentia, so keep checking for about a minute.
    const poll = async () => {
      tries += 1;
      if (tries === 1) setMsg({ tone: "ok", text: "Payment received. Turning on your new plan…" });
      // Every few tries, ask the server to check with Stripe directly (in case the payment notice is late or lost).
      const account = await (tries % 4 === 0 ? syncAccountPlan() : refreshAccountPlan()).catch(() => null);
      if (account?.plan && account.plan !== "free") {
        setMsg({ tone: "ok", text: `Welcome to ${PLANS[account.plan].name}! Your new features are unlocked.` });
        return;
      }
      if (tries < 20) timer = setTimeout(() => void poll(), 3000);
      else setMsg({ tone: "ok", text: "Payment received. Your plan will appear here within a minute; refresh if it doesn't." });
    };
    void poll();
    return () => clearTimeout(timer);
  }, []);

  // A paid plan whose renewal date has passed without an update may have missed Stripe's notice:
  // check with Stripe once per visit, so a paid renewal never shows (or acts) as Free.
  const staleChecked = useRef(false);
  const stale = signedIn && planLooksStale(billing);
  useEffect(() => {
    if (!stale || staleChecked.current) return;
    staleChecked.current = true;
    void syncAccountPlan();
  }, [stale]);

  const manage = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const url = await openBillingPortal();
      if (!isStripeUrl(url)) throw new BillingError("Something went wrong. Please try again.", "failed");
      window.location.assign(url);
    } catch (error) {
      setMsg({ tone: "error", text: error instanceof Error ? error.message : "Couldn't open billing." });
      setBusy(false);
    }
  };

  const renews = formatDate(billing?.renewsAt);
  return (
    <Panel className="stack gap-md">
      <span id="plan" className="row gap-sm" style={{ scrollMarginTop: 80 }}>
        <CreditCard size={18} /> <strong>Plan &amp; billing</strong>
      </span>
      <div className="plan-summary">
        <div className="stack" style={{ gap: 4 }}>
          <span className="row gap-sm wrap">
            <strong>{info.name}</strong> <PlanPill plan={plan} /> <span className="small muted">{plan === "free" ? "$0" : `${info.priceLabel} / month + tax`}</span>
          </span>
          <span className="small muted">
            {plan === "free"
              ? "Free includes the core practice app, 5 AI coach chats a day and your latest 10 journal entries."
              : billing?.cancelAtPeriodEnd && renews
                ? `Cancelled. You keep ${info.name} until ${renews}, then move to Free.`
                : billing?.status === "past_due"
                  ? "Your last payment didn't go through. Update your card in Manage billing to keep your plan."
                  : renews
                    ? `Renews on ${renews}. Cancel anytime.`
                    : "Renews monthly. Cancel anytime."}
          </span>
        </div>
        <span className="row gap-sm wrap">
          {plan !== "elite" && purchasable ? (
            <Link href="/pricing" className="btn btn-sm btn-primary">
              <Sparkles size={15} aria-hidden="true" /> {plan === "free" ? "See plans" : "Upgrade to Elite"}
            </Link>
          ) : null}
          {signedIn && billing?.hasBilling && purchasable ? (
            <button type="button" className="btn btn-sm" onClick={() => void manage()} disabled={busy}>
              {busy ? "Opening…" : "Manage billing"}
            </button>
          ) : null}
        </span>
      </div>
      {!signedIn && ACCOUNTS_ENABLED && purchasable ? (
        <span className="small muted">
          Paid plans belong to an account. <Link href="/signin?next=/pricing">Sign in</Link> with a confirmed email to upgrade.
        </span>
      ) : null}
      {!purchasable ? (
        <span className="small muted">Plans can&apos;t be bought in the app. If you subscribed on sentiacoach.com, sign in with that account and your plan applies here too.</span>
      ) : null}
      {msg ? (
        <span className={msg.tone === "ok" ? "form-ok" : "form-error"} role="status">
          {msg.text}
        </span>
      ) : null}
    </Panel>
  );
}
