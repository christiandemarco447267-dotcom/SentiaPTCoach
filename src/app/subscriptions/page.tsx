import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { OptionalClause } from "@/components/legal-optional";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { GOODWILL_REFUND_DAYS, LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE, MANAGED_PAYMENTS_RESELLER, MIN_AGE_PAID } from "@/lib/legal";
import { PLANS } from "@/lib/plans";

/** Mirrors PAID_COACH_FAIR_USE in worker/src/plans.ts (the server enforces it). */
const PAID_COACH_FAIR_USE = 200;

export const metadata: Metadata = pageMetadata("/subscriptions", {
  title: "Subscription, Billing & Refund Policy",
  description:
    "How Sentia's paid plans work: Base $4.99/month and Elite $14.99/month plus tax, monthly auto-renewal, how to cancel online, refunds, price changes and failed payments.",
});

export default function SubscriptionsPage() {
  const goodwill = GOODWILL_REFUND_DAYS > 0;
  return (
    <LegalPage eyebrow="Legal" title="Subscription, Billing & Refund Policy" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>The short version</h2>
        <ul className="muted">
          <li>Sentia is free to use. Base and Elite are optional monthly plans that unlock more coaching tools. Every plan uses play money only.</li>
          <li>Paid plans renew automatically every month until you cancel. You can cancel online at any time, in a few taps.</li>
          <li>
            After you cancel, you keep your plan until the end of the month you paid for. We don’t refund partial months, except where the law requires
            {goodwill ? ` and our ${GOODWILL_REFUND_DAYS}-day first-purchase goodwill refund` : ""}.
          </li>
        </ul>
        <p className="muted">
          This policy is part of the <Link href="/terms">Terms of Service</Link>. If they conflict on a billing question, this policy applies.
        </p>
      </section>

      <section className="stack gap-sm" id="plans">
        <h2>1. Plans and prices</h2>
        <div className="legal-table-wrap">
          <table className="legal-table">
            <colgroup>
              <col style={{ width: "18%" }} />
              <col style={{ width: "24%" }} />
              <col style={{ width: "58%" }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">Price</th>
                <th scope="col">What it includes</th>
              </tr>
            </thead>
            <tbody>
              {(["free", "base", "elite"] as const).map((id) => (
                <tr key={id}>
                  <td>
                    <strong>{PLANS[id].name}</strong>
                  </td>
                  <td>{PLANS[id].price === 0 ? "$0" : `${PLANS[id].priceLabel} per month, plus any applicable tax`}</td>
                  <td>{PLANS[id].highlights.join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          Prices are in US dollars. The <Link href="/pricing">Pricing</Link> page shows the current features of each plan. “Unlimited” AI coach chats are subject
          to a fair-use limit of {PAID_COACH_FAIR_USE} AI chats a day per account. Features marked “coming soon” are not included until they
          launch. You must be {MIN_AGE_PAID} or older to buy a plan.
        </p>
      </section>

      <section className="stack gap-sm" id="taxes">
        <h2>2. Taxes</h2>
        <p className="muted">
          Prices don’t include tax. Where the law requires it, sales tax, VAT or a similar tax is added at checkout based on your location, and is shown before
          you pay and on your receipt.
        </p>
      </section>

      <section className="stack gap-sm" id="auto-renewal">
        <h2>3. Automatic renewal</h2>
        <div className="legal-note">
          <p>
            <strong>
              Your plan RENEWS AUTOMATICALLY EVERY MONTH until you cancel. On the same day each month (your renewal date), we charge the payment method you used
              at checkout the plan’s price then in effect ({PLANS.base.priceLabel} for Base or {PLANS.elite.priceLabel} for Elite today), plus any applicable tax.
              You can cancel at any time online in Settings → Plan &amp; billing → Manage billing.
            </strong>
          </p>
        </div>
        <ul className="muted">
          <li>Checkout shows the plan, price, billing frequency and these renewal terms next to the button you press to subscribe.</li>
          <li>
            After you subscribe, you receive an email confirmation and receipt with the plan, price, renewal terms and how to cancel. You receive a receipt for
            every renewal as well.
          </li>
          <li>Your renewal date and the amount of your next charge are always shown in Manage billing.</li>
          <li>
            There are no free trials today. If we offer a free trial or discount later, we will tell you before checkout when it ends, what you will be charged
            after it, and how to cancel before you are charged.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm" id="cancel">
        <h2>4. How to cancel</h2>
        <ol className="muted">
          <li>Sign in at sentiacoach.com (or in the app).</li>
          <li>Open Settings → Plan &amp; billing → Manage billing. This opens Stripe’s secure billing portal.</li>
          <li>Choose “Cancel plan” and confirm.</li>
        </ol>
        <p className="muted">
          Cancelling stops all future charges. Your plan stays active until the end of the period you already paid for, then your account moves to Free. Your
          data is kept. If you can’t reach the portal, email <a href={supportMailto("Cancel my Sentia plan")}>{SUPPORT_EMAIL}</a> from your account email with
          the subject “Cancel my Sentia plan” and we will cancel it for you. Deleting your account also cancels your plan.
        </p>
      </section>

      <section className="stack gap-sm" id="changes">
        <h2>5. Upgrading and downgrading</h2>
        <p className="muted">
          You can switch between Base and Elite in Manage billing. Upgrades take effect right away and are prorated: you are charged the difference for the rest of
          the current month, and future months are billed at the new price. Downgrades are also prorated by Stripe, which usually shows as a credit applied to
          your next bill rather than a cash refund. The billing portal shows the exact amount before you confirm.
        </p>
      </section>

      <section className="stack gap-sm" id="refunds">
        <h2>6. Refunds</h2>
        <ul className="muted">
          <li>
            <strong>General rule.</strong> Payments are not refundable, and we don’t give refunds or credits for partial months or unused time, except where the
            law requires it or this policy says otherwise.
          </li>
          {goodwill ? (
            <li>
              <strong>{GOODWILL_REFUND_DAYS}-day first-purchase goodwill refund.</strong> If you are new to paid plans and unhappy, email{" "}
              <a href={supportMailto("Refund request")}>{SUPPORT_EMAIL}</a> from your account email within {GOODWILL_REFUND_DAYS} days of your first payment and
              we will refund that first payment in full and cancel the plan. This applies once per person and only to the first payment, not renewals or upgrades.
            </li>
          ) : null}
          <li>
            <strong>Our mistakes.</strong> If you were charged twice, charged after cancelling, or charged the wrong amount, tell us and we will refund the
            error.
          </li>
          <li>
            <strong>Where the law gives you more.</strong> Some places (for example the EU and UK) give consumers a right to cancel within 14 days. By starting
            to use a paid plan right away, you ask us to begin the service at once, and you may receive a refund reduced in proportion to the time used, as the
            law allows.
          </li>
          <li>Refunds go back to the original payment method and usually appear within 5 to 10 business days, depending on your bank.</li>
        </ul>
      </section>

      <section className="stack gap-sm" id="price-changes">
        <h2>7. Price changes</h2>
        <p className="muted">
          We may change the price of a plan. If we do, we will email you at least 30 days before the new price applies to your subscription, with the new price,
          when it starts and how to cancel. If you don’t cancel before your first renewal at the new price, the new price applies from then on.
        </p>
      </section>

      <section className="stack gap-sm" id="failed-payments">
        <h2>8. Failed payments</h2>
        <p className="muted">
          If a renewal payment fails (for example, an expired card), Stripe will retry it a few times over the following days and may email you to update your
          card. You can update it in Manage billing. While payment is being retried your plan may stay active; if payment still fails, the subscription is
          cancelled or paused and your account moves to Free. Your data is kept. We don’t charge late fees.
        </p>
      </section>

      <section className="stack gap-sm" id="payments">
        <h2>9. Who processes your payment</h2>
        <p className="muted">
          Payments are processed by Stripe, Inc. on Stripe’s secure checkout and billing pages, under Stripe’s terms and privacy policy. Sentia never sees or
          stores your full card number. The seller of your plan is the business named on your checkout page and receipt. Billing questions can always come to us
          at <a href={supportMailto("Billing question")}>{SUPPORT_EMAIL}</a>.
        </p>
        <OptionalClause enabled={MANAGED_PAYMENTS_RESELLER} label="Stripe Managed Payments / Link as reseller of record">
          <p className="muted">
            <strong>Reseller of record.</strong> Your purchase is sold by Link (a Stripe company named at checkout) as reseller and merchant of record through
            Stripe Managed Payments. Link charges your payment method, calculates and collects tax, issues receipts, and handles payment disputes under its own
            terms. Refund requests under this policy can still be sent to us, and we will arrange them with Link.
          </p>
        </OptionalClause>
      </section>

      <section className="stack gap-sm">
        <h2>10. Disputes and chargebacks</h2>
        <p className="muted">
          If a charge looks wrong, please email us first: most billing problems are fixed within a day or two. If you file a chargeback with your bank, we may
          pause the paid plan while it is reviewed. The <Link href="/terms#informal-resolution">informal resolution</Link> steps in the Terms also apply.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>11. Purchases in app stores</h2>
        <p className="muted">
          Paid plans aren’t sold inside the iPhone or Android apps at this time; a plan bought on sentiacoach.com works in the apps when you sign in. If we offer
          plans through the Apple App Store or Google Play later, those purchases are billed, renewed, cancelled and refunded by the store under its rules.
        </p>
      </section>

      <section className="stack gap-sm" id="referrals">
        <h2>12. Invite-a-friend program</h2>
        <ul className="muted">
          <li>
            Signed-in members can share a personal invite link or code. A friend who opens it, creates a Sentia account and subscribes to Elite gets $5 off
            their first month (Elite $14.99 becomes $9.99, plus any tax). After that, Elite renews at the normal price until cancelled.
          </li>
          <li>
            The friend must be a new subscriber: no earlier Sentia subscription on their account or email. One invite per friend, and the discount can&apos;t be
            combined with other promotion codes.
          </li>
          <li>
            When the friend&apos;s first Elite payment goes through, the member who invited them gets $5 off their next Sentia bill (applied automatically to
            the next renewal; one $5 credit per bill). Members without a paid plan keep the credit until they subscribe. Credits have no cash value and
            can&apos;t be transferred, and a member can earn up to 12 credits in any 12 months.
          </li>
          <li>
            No self-referrals: invites to your own accounts, emails or payment cards don&apos;t count. If the friend&apos;s payment is refunded or disputed within
            14 days, an unused credit is removed. We may end or change the program, or cancel credits obtained by abuse, at any time; credits already applied
            to a bill stay applied.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>13. Contact</h2>
        <p className="muted">
          Billing questions, cancellation help or refund requests: <a href={supportMailto("Billing question")}>{SUPPORT_EMAIL}</a>. Sentia is operated by
          Christian DeMarco, Silver Spring, Maryland, USA.
        </p>
      </section>
    </LegalPage>
  );
}
