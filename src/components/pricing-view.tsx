"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, Minus, Sparkles } from "lucide-react";
import { COMPARISON, PLANS, planAtLeast, PRICING_FAQ, type CompareCell, type PlanId } from "@/lib/plans";
import { fetchReferral, pendingReferral } from "@/lib/referrals";
import { BillingError, fetchBillingAvailability, isStripeUrl, LAUNCHING_SOON, openBillingPortal, startCheckout, type BillingAvailability } from "@/lib/billing-client";
import { usePlan } from "@/lib/use-plan";
import { isComplimentary } from "@/lib/plan-summary";
import { ACCOUNTS_ENABLED } from "@/lib/account-provider";

const ORDER: PlanId[] = ["free", "base", "elite"];
export const CHECKOUT_CANCELLED = "Checkout cancelled. Nothing was charged, and you can pick a plan anytime.";

function Cell({ value }: { value: CompareCell }) {
  if (value === true) return <Check size={17} className="compare-yes" aria-label="Included" />;
  if (value === false) return <Minus size={17} className="compare-no" aria-label="Not included" />;
  return <span>{value}</span>;
}

/** The buy button for one card, honest about every state (signed out, launching soon, current plan, store app). */
function PlanAction({ id, availability, busy, onBuy, onManage }: { id: PlanId; availability: BillingAvailability; busy: PlanId | "portal" | null; onBuy: (p: Exclude<PlanId, "free">) => void; onManage: () => void }) {
  const { plan, signedIn, purchasable, loading, billing } = usePlan();
  const primary = id === "elite" ? "btn btn-primary" : "btn";
  // Complimentary access: nothing to buy or switch for plans it already covers.
  if (isComplimentary(plan, billing) && planAtLeast(plan, id)) {
    return (
      <span className={plan === id ? primary : "btn"} aria-disabled="true" data-comp="true">
        {plan === id ? "Your plan · Complimentary" : `Included with ${PLANS[plan].name}`}
      </span>
    );
  }
  if (id === "free") {
    return plan === "free" ? (
      <Link href="/app" className="btn">
        {signedIn ? "Your current plan" : "Start free"}
      </Link>
    ) : (
      <button type="button" className="btn" onClick={onManage} disabled={busy !== null}>
        Switch in Manage billing
      </button>
    );
  }
  if (!purchasable) return <span className="small muted">Plans aren&apos;t sold in the app. Subscribe on sentiacoach.com, then sign in here with the same account.</span>;
  if (loading) return <span className="btn" aria-busy="true">Loading…</span>;
  if (plan === id) {
    return (
      <button type="button" className={primary} onClick={onManage} disabled={busy !== null}>
        {busy === "portal" ? "Opening…" : "Manage billing"}
      </button>
    );
  }
  if (plan !== "free") {
    return (
      <button type="button" className={primary} onClick={onManage} disabled={busy !== null}>
        {busy === "portal" ? "Opening…" : `Switch to ${PLANS[id].name}`}
      </button>
    );
  }
  if (availability === "launching-soon") {
    return (
      <button type="button" className={primary} disabled aria-disabled="true">
        Launching soon
      </button>
    );
  }
  if (!signedIn) {
    if (!ACCOUNTS_ENABLED) return <span className="small muted">Accounts aren&apos;t available on this build.</span>;
    return (
      <Link href={`/signin?next=${encodeURIComponent(`/pricing?plan=${id}`)}`} className={primary}>
        Sign in to choose {PLANS[id].name}
      </Link>
    );
  }
  return (
    <button type="button" className={primary} onClick={() => onBuy(id)} disabled={busy !== null || availability === "unknown"} data-plan={id}>
      {busy === id ? "Opening checkout…" : `Get ${PLANS[id].name}`}
    </button>
  );
}

export function PricingView() {
  const { plan, purchasable, signedIn } = usePlan();
  const [availability, setAvailability] = useState<BillingAvailability>("unknown");
  const [busy, setBusy] = useState<PlanId | "portal" | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState("");
  // A friend's invite (saved from /invite on this device, or already on the account): $5 off the first Elite month.
  const [invite, setInvite] = useState(false);

  useEffect(() => {
    let alive = true;
    // Back from Stripe Checkout without paying.
    const cancelled = new URLSearchParams(window.location.search).get("billing") === "cancelled";
    const timer = cancelled ? setTimeout(() => alive && setNotice(CHECKOUT_CANCELLED), 0) : undefined;
    void fetchBillingAvailability().then((a) => alive && setAvailability(a));
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!purchasable) return;
    let alive = true;
    const t = setTimeout(() => {
      if (pendingReferral()) setInvite(true);
    }, 0);
    if (signedIn) {
      void fetchReferral().then((r) => {
        if (alive && r?.active && r.referredBy?.discountAvailable) setInvite(true);
      });
    }
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [signedIn, purchasable]);

  // The invite's $5 couldn't be applied (Stripe refused it or couldn't confirm it): checkout didn't open.
  const [discountRetry, setDiscountRetry] = useState<Exclude<PlanId, "free"> | null>(null);

  const go = async (run: () => Promise<string>, which: PlanId | "portal") => {
    setBusy(which);
    setMessage("");
    setDiscountRetry(null);
    try {
      const url = await run();
      if (!isStripeUrl(url)) throw new BillingError("Something went wrong. Please try again.", "failed");
      window.location.assign(url);
    } catch (error) {
      if (error instanceof BillingError && error.kind === "launching-soon") setAvailability("launching-soon");
      if (error instanceof BillingError && error.kind === "discount-unavailable" && which !== "portal" && which !== "free") setDiscountRetry(which);
      setMessage(error instanceof Error ? error.message : "Something went wrong. Please try again.");
      setBusy(null);
    }
  };

  return (
    <div className="stack gap-lg animate-in" style={{ paddingBottom: 32 }}>
      <section className="pricing-hero stack gap-sm">
        <span className="pill pill-primary" style={{ width: "fit-content", margin: "0 auto" }}>
          <Sparkles size={15} aria-hidden="true" /> Plans
        </span>
        <h1 className="display-xl">Practice smarter, at your pace</h1>
        <p className="muted">Start free with play money. Upgrade when you want unlimited coaching and the deeper practice tools. Cancel anytime.</p>
      </section>

      {availability === "launching-soon" && purchasable ? (
        <p className="pricing-notice small" role="status">
          <strong>Paid plans launching soon.</strong> Everything in Free works today; nothing will be charged until plans open.
        </p>
      ) : null}
      {invite && plan !== "elite" && availability === "available" ? (
        <p className="pricing-notice small" role="status" data-testid="invite-notice">
          <strong>Friend invite:</strong> $5 off your first month of Elite ($9.99, then $14.99/month). New subscribers only; applied at checkout.
        </p>
      ) : null}
      {notice && !message ? (
        <p className="pricing-notice small" role="status">
          {notice}
        </p>
      ) : null}
      {message && message !== LAUNCHING_SOON ? (
        <p className="form-error" role="alert" style={{ textAlign: "center" }}>
          {message}
        </p>
      ) : null}
      {discountRetry ? (
        <p className="row wrap gap-sm" style={{ justifyContent: "center" }}>
          <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => go(() => startCheckout(discountRetry), discountRetry)}>
            Try the discount again
          </button>
          <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => go(() => startCheckout(discountRetry, { skipDiscount: true }), discountRetry)} data-testid="skip-discount">
            Continue at the regular price
          </button>
        </p>
      ) : null}

      <div className="pricing-grid">
        {ORDER.map((id) => {
          const p = PLANS[id];
          return (
            <article key={id} className={`panel price-card ${p.popular ? "price-card-popular" : ""} ${signedIn && plan === id ? "price-card-current" : ""}`} aria-labelledby={`plan-${id}`}>
              {p.popular ? <span className="price-card-flag">Most popular</span> : null}
              <div className="row between gap-sm">
                <h2 id={`plan-${id}`} style={{ margin: 0, fontSize: 22 }}>
                  {p.name}
                </h2>
                {signedIn && plan === id ? <span className="plan-pill">Your plan</span> : null}
              </div>
              <div className="price-amount">
                <strong>{p.priceLabel}</strong>
                <span className="muted small">{id === "free" ? "forever" : "/ month + tax"}</span>
              </div>
              <p className="small muted" style={{ margin: 0 }}>
                {p.tagline}
              </p>
              <ul className="price-features">
                {p.highlights.map((h) => (
                  <li key={h}>
                    <Check size={16} aria-hidden="true" />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
              <PlanAction id={id} availability={availability} busy={busy} onBuy={(which) => go(() => startCheckout(which), which)} onManage={() => go(openBillingPortal, "portal")} />
            </article>
          );
        })}
      </div>

      <section className="panel stack gap-md" aria-labelledby="compare-heading">
        <h2 id="compare-heading" style={{ margin: 0 }}>
          Compare plans
        </h2>
        <div className="compare-wrap">
          <table className="compare-table">
            <colgroup>
              <col className="col-feature" />
              <col />
              <col />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Feature</th>
                <th scope="col">Free</th>
                <th scope="col">Base</th>
                <th scope="col" className="col-elite">
                  Elite
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARISON.map((g) => [
                <tr key={g.group} className="compare-group">
                  <td colSpan={4}>{g.group}</td>
                </tr>,
                ...g.rows.map((r) => (
                  <tr key={r.label}>
                    <th scope="row">
                      {r.label}
                    </th>
                    <td>
                      <Cell value={r.free} />
                    </td>
                    <td>
                      <Cell value={r.base} />
                    </td>
                    <td className="col-elite">
                      <Cell value={r.elite} />
                    </td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      </section>

      <section className="stack gap-sm" aria-labelledby="pricing-faq">
        <h2 id="pricing-faq">Questions</h2>
        <div className="faq-list">
          {PRICING_FAQ.map((f) => (
            <details key={f.q} className="faq-item">
              <summary>
                <span>{f.q}</span>
              </summary>
              <p className="muted">{f.a}</p>
            </details>
          ))}
        </div>
        <p className="small muted">
          Prices in US dollars, plus any applicable tax. Paid plans renew automatically every month until you cancel; cancel anytime in Settings → Plan
          &amp; billing → Manage billing. Sentia uses play money only and is not a brokerage or investment advice. See the{" "}
          <Link href="/subscriptions">Subscription, Billing &amp; Refund Policy</Link>, <Link href="/terms#auto-renewal">Terms of Service</Link> and{" "}
          <Link href="/privacy">Privacy Policy</Link>.
        </p>
      </section>
    </div>
  );
}
