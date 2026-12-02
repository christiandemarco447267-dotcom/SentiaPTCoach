import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { OptionalClause } from "@/components/legal-optional";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import {
  ARBITRATION_ENABLED,
  LEGAL_EFFECTIVE_DATE,
  LEGAL_UPDATED_DATE,
  MANAGED_PAYMENTS_RESELLER,
  MIN_AGE_FREE,
  MIN_AGE_PAID,
} from "@/lib/legal";
import { PLANS } from "@/lib/plans";

export const metadata: Metadata = pageMetadata("/terms", {
  title: "Terms of Service",
  description:
    "The rules for using Sentia, an educational paper-trading app. Play money only. Not investment advice and not a brokerage. Covers eligibility, subscriptions and auto-renewal, acceptable use, copyright and disputes.",
});

export default function TermsPage() {
  return (
    <LegalPage eyebrow="Legal" title="Terms of Service" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>Summary</h2>
        <ul className="muted">
          <li>Sentia is a practice app. Every trade uses play money. Nothing in Sentia is investment advice, and Sentia is not a brokerage.</li>
          <li>You must be {MIN_AGE_FREE} or older to use Sentia, and {MIN_AGE_PAID} or older to buy a paid plan.</li>
          <li>
            Paid plans (Base {PLANS.base.priceLabel}/month and Elite {PLANS.elite.priceLabel}/month, plus any tax) renew automatically every month until you cancel. You can
            cancel online at any time.
          </li>
          <li>If something goes wrong, email us first. We will try to fix it before anyone goes to court.</li>
        </ul>
        <p className="muted">
          This summary is for convenience. The full Terms below are what apply. They work together with our{" "}
          <Link href="/privacy">Privacy Policy</Link>, <Link href="/subscriptions">Subscription, Billing &amp; Refund Policy</Link>,{" "}
          <Link href="/disclaimer">Financial &amp; Market Data Disclaimer</Link>, <Link href="/acceptable-use">Acceptable Use Policy</Link>,{" "}
          <Link href="/cookies">Cookies &amp; Local Storage</Link> notice and <Link href="/accessibility">Accessibility</Link> statement (together, the
          “Policies”).
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>1. Agreement</h2>
        <p className="muted">
          These Terms of Service (“Terms”) are a legal agreement between you and Christian DeMarco, an individual based in Silver Spring, Maryland, USA, who
          operates Sentia (“we”, “us”, “our”). “Sentia” means the website at sentiacoach.com, the Sentia apps for Android and iOS, and the Sentia API at
          api.sentiacoach.com. By using Sentia, creating an account or buying a plan, you agree to these Terms and the Policies. If you don’t agree, please
          don’t use Sentia.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>2. Who can use Sentia</h2>
        <ul className="muted">
          <li>
            <strong>Age {MIN_AGE_FREE} and up.</strong> You must be at least {MIN_AGE_FREE} years old to use Sentia. Sentia is not directed at children under{" "}
            {MIN_AGE_FREE}, and children under {MIN_AGE_FREE} may not use it or create an account.
          </li>
          <li>
            <strong>Ages {MIN_AGE_FREE} to 17.</strong> You may use the free version only with the permission of a parent or legal guardian, who agrees to these
            Terms for you and is responsible for your use.
          </li>
          <li>
            <strong>Paid plans are for adults.</strong> You must be at least {MIN_AGE_PAID} (or the age of majority where you live, if higher) and able to form a
            binding contract to buy a Base or Elite plan. A parent or guardian may buy a plan for a teen’s account and is then the subscriber.
          </li>
          <li>
            You may not use Sentia if the law where you live forbids it, or if you are on a U.S. government list of people who can’t receive U.S. services.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>3. Paper trading only: no real money is traded</h2>
        <p className="muted">
          <strong>Sentia is a simulator.</strong> Every balance, trade, gain and loss is simulated with play money. You can’t deposit, withdraw, win or cash out
          anything, and no real orders are ever placed. The only real money involved is the optional subscription fee for a paid plan, which buys access to
          software features. Results in Sentia don’t predict how real investments would perform.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>4. Not investment advice</h2>
        <p className="muted">
          Sentia is for education and information only. Nothing in it (insights, scores, the AI coach, the Help chat, lessons, examples, alerts or prices) is
          investment, financial, tax or legal advice, or a recommendation or offer to buy, sell or hold any security. You alone are responsible for your real-world
          financial decisions. Consider talking to a licensed professional before investing. The <Link href="/disclaimer">Disclaimer</Link> explains more.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>5. Not a brokerage</h2>
        <p className="muted">
          Sentia is not a broker-dealer, investment adviser, bank or other financial institution, and is not registered as one. It does not hold money or
          securities, execute real trades, or connect to any brokerage account.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>6. Market data</h2>
        <p className="muted">
          Prices come from third-party providers (Finnhub, with Yahoo Finance as a backup) or are simulated and labelled <strong>Demo</strong>. Prices may be
          delayed, incomplete or wrong, and must never be used for real trading. Market data is provided “as is” and may be subject to the providers’ own terms.
          You may not copy or redistribute market data from Sentia.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>7. Your account</h2>
        <ul className="muted">
          <li>
            Accounts are optional and free. Give a real email address you control. New email accounts must confirm the address before they can be used.
          </li>
          <li>
            Keep your password and devices secure, use “Remember me” only on devices you own, and tell us at{" "}
            <a href={supportMailto("Account security")}>{SUPPORT_EMAIL}</a> if you think someone else has used your account.
          </li>
          <li>You are responsible for what happens under your account. One person per account. Don’t share, sell or transfer accounts.</li>
          <li>
            If you sign in with Google or Apple, their terms also apply to that sign-in. If you turn on Face ID, Touch ID or a passkey, your device’s own security
            settings apply.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>8. Your data and cloud save</h2>
        <p className="muted">
          What you enter in Sentia is yours. Without an account it lives only on your device, and you are responsible for backing it up (Settings → Export JSON).
          With an account, Sentia saves a copy to our servers so it follows you between devices. We work to keep it safe, but cloud save is a convenience, not a
          guaranteed backup, so keep your own export of anything important. You can delete your data at any time (see{" "}
          <Link href="/delete-account">Delete your data</Link>). The <Link href="/privacy">Privacy Policy</Link> explains what we collect and why.
        </p>
      </section>

      <section className="stack gap-sm" id="subscriptions">
        <h2>9. Subscriptions, auto-renewal and payments</h2>
        <p className="muted">
          Sentia’s core practice app is free. Optional paid plans unlock extra coaching and practice tools. Every plan uses play money only. The full rules are in
          the <Link href="/subscriptions">Subscription, Billing &amp; Refund Policy</Link>, which is part of these Terms.
        </p>
        <div className="legal-note stack gap-sm" id="auto-renewal">
          <p>
            <strong>
              Automatic renewal terms. When you buy Base ({PLANS.base.priceLabel} per month) or Elite ({PLANS.elite.priceLabel} per month), your subscription
              starts right away and RENEWS AUTOMATICALLY EVERY MONTH until you cancel. We charge the payment method you gave at checkout at the start of each
              monthly period, at the price then in effect, plus any applicable tax. You can cancel at any time online in Settings → Plan &amp; billing → Manage
              billing. Cancelling stops future charges; your plan stays active until the end of the period you already paid for.
            </strong>
          </p>
          <p className="muted">
            Before you pay, checkout shows the plan, price, billing frequency and these renewal terms next to the button you press to subscribe. After you
            subscribe, you get a confirmation by email that repeats these terms and how to cancel. If we change the price, we tell you at least 30 days before the new price applies,
            and you can cancel before then.
          </p>
        </div>
        <ul className="muted">
          <li>
            <strong>Upgrades and downgrades.</strong> Plan changes are made in the billing portal. Upgrades take effect right away and are prorated: you pay the
            difference for the rest of the current period.
          </li>
          <li>
            <strong>Refunds.</strong> Except where the law requires otherwise, payments are not refundable and there are no credits for partial months. See the{" "}
            <Link href="/subscriptions#refunds">refund rules</Link>, including our first-purchase goodwill refund.
          </li>
          <li>
            <strong>Fair use.</strong> “Unlimited” AI coach chats on Base and Elite are subject to a fair-use limit (currently 200 AI chats a day per account) to
            prevent abuse. The built-in offline coach keeps working after the limit, and the count resets daily.
          </li>
          <li>
            <strong>Payment processing.</strong> Payments are processed by Stripe, Inc. on Stripe’s secure pages, under Stripe’s terms. Sentia never receives or
            stores your full card number. Whoever is shown as the seller on your checkout page and receipt is the seller for that payment.
          </li>
          <li>
            <strong>App stores.</strong> Paid plans aren’t sold inside the iPhone or Android apps at this time. A plan bought on sentiacoach.com applies when you
            sign in to the same account in the app. If in-app purchases are offered later, the app store’s billing and refund rules apply to those purchases.
          </li>
          <li>
            <strong>Deleting your account</strong> also cancels an active subscription. It does not refund the current period except as the{" "}
            <Link href="/subscriptions#refunds">refund rules</Link> or the law provide.
          </li>
        </ul>
        <OptionalClause enabled={MANAGED_PAYMENTS_RESELLER} label="Stripe Managed Payments / Link as reseller of record">
          <p className="muted">
            <strong>Reseller of record.</strong> Paid plans are sold to you by Link (a Stripe company, as named at checkout), which acts as the reseller and merchant of record for your purchase through Stripe Managed Payments. Link handles the payment, calculates
            and collects sales tax or VAT, issues your receipt and handles payment-related questions such as chargebacks, under Link’s own terms and privacy
            policy. Sentia still provides the service and its support, and these Terms still govern your use of Sentia.
          </p>
        </OptionalClause>
      </section>

      <section className="stack gap-sm">
        <h2>10. Features and changes</h2>
        <p className="muted">
          Features differ by plan, as shown on the <Link href="/pricing">Pricing</Link> page. Price alerts with push notifications are part of Elite. Features
          marked “coming soon” (such as Leagues) are not yet available and may change or never launch; they are not part of what you pay for until they are
          released. We may add, change or remove features. If a change takes away something important that you are paying for, we will tell you first and you
          can cancel.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>11. AI features</h2>
        <p className="muted">
          Ask Sentia (the AI coach) and the Help chat write answers automatically using an AI provider. Answers can be incomplete, out of date or simply wrong. They
          are educational only, and they can’t see or change your account. Don’t rely on them for real financial decisions, and don’t enter passwords, codes or
          sensitive personal information. You may not use AI answers to give others investment advice.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>12. Acceptable use</h2>
        <p className="muted">
          You agree to follow the <Link href="/acceptable-use">Acceptable Use Policy</Link>. In short: don’t break the law, harm others, attack or overload
          Sentia, scrape it, get around its limits, misuse the AI features, or use Sentia to give investment advice or run contests for money.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>13. Your content and feedback</h2>
        <p className="muted">
          You keep ownership of what you write in Sentia (for example theses, journal notes and feedback). You give us a limited permission to store, copy and
          process it only to run Sentia for you, such as saving it to your cloud save or sending your question to the AI coach. If you send feedback or ideas, you
          let us use them to improve Sentia without owing you anything. Don’t submit anything you don’t have the right to share.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>14. Intellectual property</h2>
        <p className="muted">
          The Sentia name, logo, design and written content are owned by Christian DeMarco and protected by copyright and trademark laws. You may use Sentia for
          your own personal, non-commercial learning. The app’s source code is published separately under the license in its repository (the MIT License), which
          governs use of that code; it does not grant rights to the Sentia name or logo. Third-party names, logos and data belong to their owners.
        </p>
      </section>

      <section className="stack gap-sm" id="copyright">
        <h2>15. Copyright complaints (DMCA)</h2>
        <p className="muted">
          We respect copyright. If you believe something on Sentia infringes your copyright, send a notice to our designated copyright agent that includes:
        </p>
        <ul className="muted">
          <li>your physical or electronic signature;</li>
          <li>a description of the copyrighted work you say is infringed;</li>
          <li>where the material is on Sentia (a link or clear description);</li>
          <li>your name, mailing address, phone number and email;</li>
          <li>a statement that you have a good-faith belief the use is not authorized by the copyright owner, its agent or the law; and</li>
          <li>a statement, under penalty of perjury, that your notice is accurate and that you are the owner or authorized to act for the owner.</li>
        </ul>
        <p className="muted">
          <strong>Copyright agent:</strong> Christian DeMarco, Attn: Copyright Agent, Sentia, Silver Spring, Maryland, USA. Email:{" "}
          <a href={supportMailto("DMCA notice")}>{SUPPORT_EMAIL}</a> (subject “DMCA notice”). A full mailing address is available on request. If your material
          was removed and you believe that was a mistake, you may send a counter-notice with the information required by 17 U.S.C. § 512(g). We may close the
          accounts of repeat infringers.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>16. Other services and links</h2>
        <p className="muted">
          Sentia uses and links to services we don’t control, such as Stripe, Google, Apple, market-data providers and app stores. Their terms and privacy
          policies apply to your use of them, and we are not responsible for them.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>17. Suspension and termination</h2>
        <p className="muted">
          You can stop using Sentia and delete your account at any time in Settings. We may suspend or close an account, or limit access to Sentia, if you break
          these Terms, if we need to protect users or the service, if the law requires it, or if an email account is never confirmed. Where reasonable we will
          tell you first. We may also change or discontinue Sentia or any feature. If we shut down paid plans, we will stop future charges and refund any prepaid
          period we can’t provide; if we shut down account services, we will try to give notice so you can export your data. Sections that by their nature should
          survive (for example 3 to 6, 13, 14 and 18 to 23) continue after termination.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>18. No warranty</h2>
        <p className="muted legal-caps">
          SENTIA IS PROVIDED “AS IS” AND “AS AVAILABLE”, WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR
          PURPOSE, ACCURACY AND NON-INFRINGEMENT. We don’t promise that Sentia, its prices or its AI answers will be accurate, uninterrupted, error-free or
          secure, or that data will never be lost. Some places don’t allow these exclusions, so some may not apply to you.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>19. Limitation of liability</h2>
        <p className="muted legal-caps">
          TO THE FULLEST EXTENT THE LAW ALLOWS, WE ARE NOT LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF
          PROFITS, MONEY, DATA OR GOODWILL, ARISING FROM YOUR USE OF (OR INABILITY TO USE) SENTIA, INCLUDING ANY REAL-WORLD INVESTMENT DECISION YOU MAKE. OUR TOTAL
          LIABILITY FOR ANY CLAIM ABOUT SENTIA IS LIMITED TO THE GREATER OF US$50 OR THE AMOUNT YOU PAID US IN THE 12 MONTHS BEFORE THE CLAIM.
        </p>
        <p className="muted">
          Some places don’t allow these limits, so they may not fully apply to you. Nothing in these Terms limits liability that can’t be limited by law, such as
          for fraud or, where applicable, gross negligence or intentional misconduct.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>20. Indemnity</h2>
        <p className="muted">
          To the extent the law allows, you agree to cover our reasonable losses and costs (including reasonable lawyers’ fees) from claims by others that arise
          because you broke these Terms or the law, or misused Sentia. This does not apply to claims caused by our own fault.
        </p>
      </section>

      <section className="stack gap-sm" id="informal-resolution">
        <h2>21. Informal resolution first</h2>
        <p className="muted">
          Most problems can be solved quickly by email. Before either of us starts a lawsuit or other formal claim, the one with the complaint must send a written
          notice to the other describing the problem and the fix wanted. Send yours to <a href={supportMailto("Dispute notice")}>{SUPPORT_EMAIL}</a> with the
          subject “Dispute notice” and the email on your account; we will send ours to your account email. We both agree to try in good faith to resolve it for
          60 days after the notice is received. Time limits for bringing a claim are paused during those 60 days. This step does not apply to urgent requests
          to stop unauthorized use of accounts, data or intellectual property, or to small-claims cases.
        </p>
      </section>

      <section className="stack gap-sm" id="governing-law">
        <h2>22. Governing law and courts</h2>
        <p className="muted">
          These Terms are governed by the laws of the State of Maryland and applicable U.S. federal law, without regard to conflict-of-law rules. Except as
          section 23 may say, any dispute that isn’t resolved informally will be handled only in the state or federal courts located in Maryland, and you and we
          agree to their jurisdiction. Either of us may instead bring an individual claim in small-claims court if it qualifies. If you are a consumer and the
          law where you live gives you the right to bring a claim in your local courts or under your local consumer-protection laws, these Terms don’t take that
          right away.
        </p>
      </section>

      <section className="stack gap-sm" id="arbitration">
        <h2>23. Arbitration</h2>
        <p className="muted">
          {ARBITRATION_ENABLED
            ? "Disputes are resolved by individual arbitration as described below."
            : "There is no arbitration agreement in these Terms. Disputes are handled as described in sections 21 and 22."}
        </p>
        <OptionalClause enabled={ARBITRATION_ENABLED} label="individual arbitration and class-action waiver">
          <p className="muted legal-caps">
            PLEASE READ THIS CAREFULLY. IT AFFECTS YOUR RIGHTS. IT MEANS DISPUTES ARE DECIDED BY AN ARBITRATOR, NOT A JUDGE OR JURY, AND ONLY ON AN INDIVIDUAL
            BASIS.
          </p>
          <ul className="muted">
            <li>
              <strong>Agreement to arbitrate.</strong> If a dispute about Sentia or these Terms is not resolved under section 21, you and we agree to resolve it
              by binding individual arbitration under the Federal Arbitration Act, administered by the American Arbitration Association (AAA) under its Consumer
              Arbitration Rules. The arbitration may be held by video or phone, or in the county where you live.
            </li>
            <li>
              <strong>Exceptions.</strong> Either of us may bring an individual claim in small-claims court, and either of us may ask a court to stop the
              infringement or misuse of intellectual property.
            </li>
            <li>
              <strong>Class-action waiver.</strong> Claims may be brought only individually, not as a plaintiff or class member in any class, collective or
              representative action, and the arbitrator may not combine claims of more than one person. If this waiver is found unenforceable for a claim, that
              claim goes to the Maryland courts under section 22 instead of arbitration.
            </li>
            <li>
              <strong>Costs.</strong> We will pay the AAA filing, administration and arbitrator fees for any claim under US$10,000 that is not frivolous.
            </li>
            <li>
              <strong>Opt out.</strong> You can opt out of this section within 30 days after you first accept these Terms by emailing {SUPPORT_EMAIL} with the
              subject “Arbitration opt-out” and your account email. Opting out does not affect anything else in these Terms.
            </li>
            <li>
              <strong>Changes.</strong> If we change this section, the change will not apply to a dispute we already knew about, and you can reject the change
              within 30 days by emailing us.
            </li>
          </ul>
        </OptionalClause>
      </section>

      <section className="stack gap-sm">
        <h2>24. App stores</h2>
        <p className="muted">
          If you downloaded Sentia from the Apple App Store or Google Play, the store’s terms also apply (for Apple, the Licensed Application End User License
          Agreement). These Terms are between you and us, not Apple or Google. Apple and Google are not responsible for Sentia, its content, maintenance, support
          or any claim about it. Apple and its subsidiaries are third-party beneficiaries of these Terms and may enforce them against you as an app user.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>25. General</h2>
        <p className="muted">
          These Terms and the Policies are the whole agreement between you and us about Sentia. If part of them can’t be enforced, the rest still applies. If we
          don’t enforce a right right away, we haven’t given it up. You can’t transfer these Terms without our consent; we may transfer them as part of a
          reorganization (for example, to a company the operator forms to run Sentia) or a sale of Sentia, and will tell you if that happens. Notices to you may
          be sent by email or shown in the app.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>26. Changes to these Terms</h2>
        <p className="muted">
          We may update these Terms. We will change the dates at the top and, for significant changes, tell signed-in users in the app or by email at least 14
          days before they take effect (30 days for a price change). If you keep using Sentia after a change takes effect, you accept the updated Terms. If you
          don’t agree, stop using Sentia and cancel any plan before the change applies.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>27. Contact</h2>
        <p className="muted">
          Questions about these Terms: <a href={supportMailto("Terms question")}>{SUPPORT_EMAIL}</a> or <Link href="/support">Help &amp; support</Link>. Sentia is
          operated by Christian DeMarco, Silver Spring, Maryland, USA.
        </p>
      </section>
    </LegalPage>
  );
}
