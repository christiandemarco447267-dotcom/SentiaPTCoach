import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE, MIN_AGE_FREE } from "@/lib/legal";

export const metadata: Metadata = pageMetadata("/privacy", {
  title: "Privacy Policy",
  description:
    "How Sentia (website, Android and iOS apps) handles your data: optional accounts, cloud save, the AI coach and Help chat, payments, push alerts, feedback and opt-in usage counts. We don't sell or share your data. Includes US state and EEA/UK privacy rights.",
});

/** One row of the data table: what we collect, why, who processes it and how long it is kept. */
type DataRow = { category: string; examples: string; purpose: string; processor: string; retention: string };

const DATA_ROWS: DataRow[] = [
  {
    category: "Practice data on your device",
    examples: "Cash balance, holdings, trades, theses, journal, watchlist, price alerts, profile name, settings, coach chat",
    purpose: "Run the app",
    processor: "None: stays on your device",
    retention: "Until you clear it, delete it in Settings or uninstall",
  },
  {
    category: "Account identifiers",
    examples: "Email, name (if given), Google or Apple sign-in ID, internal account ID",
    purpose: "Create and secure your account; send account emails",
    processor: "Cloudflare (Workers KV); Google or Apple if you use them",
    retention: "Until you delete your account. Unconfirmed sign-ups: 7 days",
  },
  {
    category: "Sign-in secrets",
    examples: "Password hash (PBKDF2-SHA256), session-token hashes, passkey public keys, hashed codes and links",
    purpose: "Sign you in safely",
    processor: "Cloudflare",
    retention: "Sessions 12 hours or 30 days; codes 30 minutes; passkeys until removed",
  },
  {
    category: "Cloud save",
    examples: "Your practice portfolio, coach conversation and one backup copy",
    purpose: "Sync between your devices",
    processor: "Cloudflare (Workers KV)",
    retention: "Until you delete your account",
  },
  {
    category: "Payment and plan details",
    examples: "Stripe customer and subscription IDs, plan, status, renewal date. Card details go to Stripe only",
    purpose: "Sell and manage paid plans",
    processor: "Stripe (and Link, if shown as seller at checkout)",
    retention: "Plan data until you delete your account; Stripe keeps payment records as the law requires",
  },
  {
    category: "AI coach questions",
    examples: "Your question plus a summary of your paper account (no name or email)",
    purpose: "Write coach answers",
    processor: "OpenAI (through our API)",
    retention: "Not stored by our API; OpenAI keeps API data under its own policy (up to 30 days)",
  },
  {
    category: "Help chat questions",
    examples: "Your question and recent messages in that chat (no account data)",
    purpose: "Answer support questions the FAQ can’t",
    processor: "OpenAI (through our API)",
    retention: "Not stored by our API; OpenAI as above",
  },
  {
    category: "Push alert subscription (Elite)",
    examples: "Your browser’s push address and keys, and your active alerts (ticker, above/below, price)",
    purpose: "Send price alerts when Sentia is closed",
    processor: "Cloudflare; your browser’s push service (Google, Mozilla, Apple or Microsoft)",
    retention: "Until you turn alerts off, or 60 days without an update",
  },
  {
    category: "Feedback and survey answers",
    examples: "Message, type, rating, email (only if you type one), optional technical details and portfolio summary",
    purpose: "Fix bugs and improve Sentia",
    processor: "Cloudflare; a private Discord or Slack channel",
    retention: "Up to 1 year",
  },
  {
    category: "Anonymous usage counts (opt-in)",
    examples: "Page names and named events added to daily totals",
    purpose: "See which features are used",
    processor: "Cloudflare",
    retention: "About 13 months",
  },
  {
    category: "Security and abuse counters",
    examples: "Failed sign-ins per email, emails sent per address, requests per network (by a daily-changing hash of your IP)",
    purpose: "Stop abuse and control costs",
    processor: "Cloudflare",
    retention: "15 minutes to 24 hours (daily counters expire with the day)",
  },
  {
    category: "Technical request data",
    examples: "IP address, browser type, time of request",
    purpose: "Deliver pages and API responses",
    processor: "Cloudflare (API), GitHub Pages (website)",
    retention: "Not stored by us; kept in the providers’ logs under their policies",
  },
  {
    category: "Account emails",
    examples: "Your email address and the email we send (codes, links)",
    purpose: "Verify your email and reset your password",
    processor: "Resend",
    retention: "Resend’s delivery logs, under its policy",
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage eyebrow="Legal" title="Privacy Policy" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>The short version</h2>
        <ul className="muted">
          <li>Sentia is a paper-trading practice app. You can use it without an account, and then your data stays on your device.</li>
          <li>
            If you create an account, we keep only what is needed to run it: your email, a securely hashed password (or your Google / Apple sign-in ID), passkey
            public keys, your practice portfolio and your coach conversation.
          </li>
          <li>We don’t sell or share your personal information, we don’t show ads, and we don’t use advertising cookies or third-party analytics.</li>
          <li>You can see, export, correct or delete your data at any time, wherever you live.</li>
        </ul>
        <p className="muted">
          This policy covers the Sentia website (sentiacoach.com), the Sentia apps for Android and iOS, and the Sentia API (together, “Sentia”). Sentia is run by
          Christian DeMarco, an individual in Silver Spring, Maryland, USA (“we”, “us”), who decides how your data is used (the “controller”). Questions:{" "}
          <a href={supportMailto("Privacy question")}>{SUPPORT_EMAIL}</a>.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>1. Using Sentia without an account</h2>
        <p className="muted">
          Everything you enter (cash balance, holdings, trades, theses, journal, price alerts, profile name and preferences) is saved on the device you are using:
          in your browser’s <code>localStorage</code> on the web, or in the app’s private storage on Android and iOS. It is not sent to us. The website also keeps
          an offline copy of the app’s own files so it opens without a connection. Clearing your browser data or uninstalling the app deletes what is on that
          device. The <Link href="/cookies">Cookies &amp; Local Storage</Link> page lists every item Sentia stores on your device.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>2. Accounts (optional)</h2>
        <ul className="muted">
          <li>
            <strong>Email and password.</strong> We store your email address, your name if you give one, and your password only as a salted PBKDF2-SHA256 hash
            (we never store or see the password itself).
          </li>
          <li>
            <strong>Email verification.</strong> New email accounts must confirm the address before they can be used. We email a 6-digit code and a one-time link
            that expire after 30 minutes; only hashed copies are stored. Unconfirmed sign-ups are deleted after 7 days.
          </li>
          <li>
            <strong>Password reset.</strong> If you ask, we email a one-time code and link (also hashed, also 30 minutes). Resetting your password signs you out
            everywhere else.
          </li>
          <li>
            <strong>Face ID / Touch ID / passkeys.</strong> If you turn this on, your device creates a passkey. Your face or fingerprint never leaves your device;
            we store only the passkey’s public key, a name for it (like “iPhone”) and when it was created and last used.
          </li>
          <li>
            <strong>Signed-in devices, sign-in alerts and 2-step sign-in.</strong> For each sign-in we keep a hash of a random device ID stored in your browser, a
            coarse device label from your browser’s user agent (like “Safari on iPhone”), an approximate place from Cloudflare’s network data (city and country
            only; never your IP address or precise location) and when it signed in and was last active. We use this to list your signed-in devices, to email you
            when a new device signs in (you can turn this off in Settings → Security) and to remember devices you trust for 2-step sign-in. Sessions leave the
            list when they end; trusted devices after 30 days; it is all deleted with your account. 2-step codes and recovery codes are stored only as hashes.
          </li>
          <li>
            <strong>Continue with Google or Apple.</strong> We receive a signed token from Google or Apple with an ID for you, your email (Apple may give a private
            relay address), whether they verified it, and sometimes your name. We use it only to sign you in. If the provider hasn’t verified the email, we don’t
            use it as your account email.
          </li>
          <li>
            <strong>Sessions and “Remember me”.</strong> When you sign in, your browser keeps a random session token. With Remember me on, it is kept in{" "}
            <code>localStorage</code> for up to 30 days; with it off, in <code>sessionStorage</code> until you close the tab (at most 12 hours). We store only a
            hash of the token. These are not cookies and are not used for tracking.
          </li>
          <li>
            <strong>Cloud save.</strong> While you’re signed in, your practice portfolio and your Ask Sentia conversation are saved to your account automatically so
            they follow you to other devices. If two devices disagree, the older copy is kept as one backup you can restore in Settings.
          </li>
          <li>
            <strong>Security limits.</strong> To stop abuse we keep short-lived counters: failed sign-ins per email (15 minutes), emails sent per address (24
            hours), and requests per network, keyed by a one-way hash of your IP address that changes daily. We don’t store IP addresses.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm" id="data-table">
        <h2>3. What we collect, why, who processes it and how long we keep it</h2>
        <div className="legal-table-wrap">
          <table className="legal-table">
            <colgroup>
              <col style={{ width: "18%" }} />
              <col style={{ width: "26%" }} />
              <col style={{ width: "18%" }} />
              <col style={{ width: "19%" }} />
              <col style={{ width: "19%" }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">Examples</th>
                <th scope="col">Purpose</th>
                <th scope="col">Processor</th>
                <th scope="col">Retention</th>
              </tr>
            </thead>
            <tbody>
              {DATA_ROWS.map((row) => (
                <tr key={row.category}>
                  <td>
                    <strong>{row.category}</strong>
                  </td>
                  <td>{row.examples}</td>
                  <td>{row.purpose}</td>
                  <td>{row.processor}</td>
                  <td>{row.retention}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          We don’t collect sensitive information such as government ID numbers, precise location, health data, contacts, photos or financial account numbers.
          The app never asks for real brokerage or bank details.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>4. Who processes data for us</h2>
        <p className="muted">We use a small number of service providers, only for the purposes below. They may not use your data for their own advertising.</p>
        <ul className="muted">
          <li>
            <strong>Cloudflare</strong> runs the Sentia API (api.sentiacoach.com) and stores account, cloud-save, push-alert and feedback data in Cloudflare
            Workers KV. Like any web server, it processes your IP address to deliver requests.
          </li>
          <li>
            <strong>Resend</strong> delivers our account emails (verification and password reset). It receives your email address and the email’s content.
          </li>
          <li>
            <strong>Stripe</strong> processes payments for paid plans (Base and Elite), only if you subscribe. Stripe collects your card and billing details
            directly on its own pages under its own privacy policy; Sentia never sees or stores your full card number. We receive and keep your Stripe customer
            and subscription IDs, your plan, its status and renewal date, and we give Stripe your account email and an internal account ID so payments match
            your account. If your checkout page names Link (a Stripe company) as the seller, Link also receives your payment details as the reseller.
          </li>
          <li>
            <strong>OpenAI</strong> writes answers for Ask Sentia (the AI coach) and for Help chat questions the FAQ can’t answer (see section 5). Under OpenAI’s
            API terms, data sent through the API is not used to train its models by default.
          </li>
          <li>
            <strong>Finnhub and Yahoo Finance</strong> provide market prices. They receive only the ticker symbols being looked up, from our server, never your
            identity or holdings.
          </li>
          <li>
            <strong>Web push services</strong> (Google, Mozilla, Apple or Microsoft, depending on your browser) deliver Elite price alerts to your device. They
            receive the alert message, not your name or email.
          </li>
          <li>
            <strong>Google and Apple</strong>, only if you choose to sign in with them, under their own privacy policies.
          </li>
          <li>
            <strong>GitHub Pages</strong> hosts the website’s files and may log standard technical information (such as IP address and browser type) when serving
            pages.
          </li>
          <li>
            <strong>Discord or Slack</strong> may receive a copy of feedback messages in a private channel only we can read.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>5. AI coach and Help chat</h2>
        <ul className="muted">
          <li>
            <strong>Ask Sentia (AI coach).</strong> Quick-question chips and the offline coach run on your device. When you type a question, it is sent with a short
            summary of your paper account (cash and total value, holdings, up to 10 recent trades with mood tags, Bias Radar findings, Discipline Score, thesis
            titles and risks, and your return vs. the S&amp;P 500) through the Sentia API to OpenAI. It never includes your name, email or profile. Your
            conversation is saved on your device and, if you are signed in, in your cloud save. “Clear chat” removes it.
          </li>
          <li>
            <strong>Help chat.</strong> Answers from the FAQ are found on your device. If the FAQ has no match, your question (and the last few messages of that
            chat) is sent to OpenAI through the Sentia API, without any portfolio or account data. The chat refuses to send anything that looks like a code or a
            password.
          </li>
          <li>
            The Sentia API doesn’t store questions or answers. It counts AI questions per day (per account, or per network for guests using the daily-changing IP
            hash) to apply plan limits and control costs.
          </li>
          <li>Please don’t type personal details (like your full name, address or account numbers) into either chat.</li>
        </ul>
      </section>

      <section className="stack gap-sm" id="push">
        <h2>6. Push notifications (Elite price alerts)</h2>
        <p className="muted">
          Price alerts are checked inside the app while Sentia is open. Elite members can also turn on background alerts. If you do, your browser asks your
          permission to show notifications, then creates a push subscription (an address and keys that belong to your browser’s push service). We store that
          subscription with your active alerts (alert ID, ticker, above or below, and price) under a hashed key in Cloudflare Workers KV. We don’t store your name,
          email or portfolio with it. Every 15 minutes our server checks prices for active alerts and, when one triggers, sends an encrypted notification through
          your browser’s push service. Turning alerts off, revoking notification permission, or deleting your data removes the subscription; unused subscriptions
          expire after 60 days.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>7. Feedback, surveys and usage counts</h2>
        <ul className="muted">
          <li>
            <strong>Feedback</strong> sends your message, the type (bug, idea or praise), your email only if you type one, and (if the technical-details box is
            ticked) the page, app version, screen size, browser user-agent and whether prices were live. A portfolio summary is included only if you tick that
            box. Messages are kept in Cloudflare Workers KV for up to one year and may be forwarded to a private Discord or Slack channel only we can read.
          </li>
          <li>
            <strong>The one-time survey</strong> (shown once, about a week after you start) sends your 1–5 rating and any answer you type, the same way as feedback.
          </li>
          <li>
            <strong>Anonymous usage counts</strong> are off until you opt in (Settings → Usage statistics). When on, Sentia sends page names and a few named events
            (for example <code>trade_placed</code>), which are added to daily totals. No user ID, device ID, IP address, tickers, amounts or text are kept. Totals
            are kept for about 13 months. You can turn this off at any time. These counts also include anonymous sign-up and return steps (such as
            &ldquo;first trade&rdquo; or &ldquo;came back a week later&rdquo;): your device remembers on its own which steps it has already counted and the week
            it first opened Sentia, only a +1 for that step or week is sent, and nothing is sent if your browser uses Do Not Track or Global Privacy Control.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>8. How long we keep data</h2>
        <ul className="muted">
          <li>Account, passkeys and cloud save: until you delete your account (or we close it under the Terms).</li>
          <li>Daily server backups of the cloud save: 14 days. Deleting your account removes it from them at the same time.</li>
          <li>Unconfirmed sign-ups: deleted after 7 days. Verification and reset codes: 30 minutes. Sessions: 12 hours or 30 days.</li>
          <li>Push alert subscriptions: until turned off, or 60 days without an update.</li>
          <li>Security counters: 15 minutes to 24 hours. Feedback: up to 1 year. Usage totals: about 13 months.</li>
          <li>
            Stripe keeps payment records as financial and tax laws require. Emails we send may be kept in Resend’s delivery logs under its own retention policy.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm" id="no-sale">
        <h2>9. We don’t sell or share your personal information</h2>
        <p className="muted">
          <strong>We do not sell personal information, and we do not share it for cross-context behavioral advertising or targeted advertising.</strong> We
          don’t show ads, use advertising cookies, or build profiles to make decisions about you that have legal or similarly significant effects. We have not
          done so in the last 12 months. We disclose personal information only to the service providers listed above, to do work for us; if the law requires
          it; to protect people’s safety or Sentia’s security; or as part of a reorganization or sale of Sentia, in which case this policy continues to protect
          it.
        </p>
        <p className="muted">
          <strong>Global Privacy Control (GPC).</strong> If your browser sends a GPC signal, we treat it as a request to opt out of sale, sharing and targeted
          advertising. Because we don’t do any of those, nothing changes in the app, but we honor the signal for your browser and, if you are signed in, your
          account.
        </p>
      </section>

      <section className="stack gap-sm" id="your-rights">
        <h2>10. Your privacy rights</h2>
        <p className="muted">
          <strong>Everyone</strong> can ask us to tell them what we hold about them, give a copy, correct it or delete it. Many of these are self-serve: Settings →
          Export JSON gives a copy, and Settings → Delete my data deletes it. You can also email{" "}
          <a href={supportMailto("Privacy request")}>{SUPPORT_EMAIL}</a> with the subject “Privacy request”.
        </p>
        <p className="muted">
          <strong>US state privacy laws.</strong> Residents of California (CCPA as amended by the CPRA), Virginia, Colorado, Connecticut, Maryland (MODPA), Utah,
          Texas, Oregon, Montana, Iowa, Delaware, New Hampshire, New Jersey, Nebraska, Tennessee, Minnesota, Indiana, Kentucky, Rhode Island and other states with
          similar laws may have the right to:
        </p>
        <ul className="muted">
          <li>know what personal information we collect, use and disclose, and get a copy in a portable format;</li>
          <li>correct inaccurate information;</li>
          <li>delete information;</li>
          <li>opt out of sale, sharing, targeted advertising and certain profiling (we don’t do any of these);</li>
          <li>limit use of sensitive personal information (we don’t collect it);</li>
          <li>get a list of the categories of third parties we disclose data to (see section 4); and</li>
          <li>not be treated differently for using these rights. We will never charge more or give a worse service because you used them.</li>
        </ul>
        <p className="muted">
          Some of these laws apply only to larger businesses and may not apply to Sentia, but we honor these requests from everyone. We answer within 45 days
          (we may extend once by 45 more days if needed, and will tell you why). To protect you, we confirm your identity before acting, usually by having you
          make the request from your account email or sign in. An authorized agent may make a request for you with your signed permission; we may ask you to
          confirm. If we decline your request, you can <strong>appeal</strong> by replying with the subject “Privacy appeal”. We will answer the appeal within 60
          days (45 days in some states), and if you are still unhappy you can contact your state attorney general.
        </p>
        <p className="muted">
          <strong>California details.</strong> In the last 12 months we collected these categories under California law: identifiers (email, account and sign-in
          IDs); commercial information (your plan and subscription status); internet or network activity (technical request data, opt-in usage counts); and
          inferences about your practice trading habits that the app creates (such as Bias Radar and the Discipline Score), which stay in your account and are
          only used to coach you. Sources: you, your device and, if you use them, Google, Apple and Stripe. Purposes and recipients are in sections 3 and 4.
          California’s “Shine the Light” law: we don’t disclose personal information to third parties for their direct marketing.
        </p>
      </section>

      <section className="stack gap-sm" id="eea-uk">
        <h2>11. Visitors in the EEA, UK and Switzerland</h2>
        <ul className="muted">
          <li>
            <strong>Controller:</strong> Christian DeMarco, Silver Spring, Maryland, USA (<a href={supportMailto("GDPR request")}>{SUPPORT_EMAIL}</a>).
          </li>
          <li>
            <strong>Legal bases:</strong> to provide the service you ask for (contract) for accounts, cloud save, plans, the AI coach, Help chat and alerts; our
            legitimate interests in keeping Sentia secure, preventing abuse and fixing bugs (security counters, technical data, feedback you send); your consent
            for optional usage counts and push notifications (you can withdraw it at any time); and legal obligations (for example tax records kept by Stripe).
          </li>
          <li>
            <strong>Your rights:</strong> access, correction, deletion, restriction, portability, objection, and withdrawal of consent. You can also complain to
            your local data protection authority (in the UK, the ICO).
          </li>
          <li>
            <strong>International transfers:</strong> Sentia is run from the United States, so your data is processed there. Our providers use legal transfer
            tools such as the EU-US Data Privacy Framework (and its UK and Swiss extensions) or Standard Contractual Clauses.
          </li>
          <li>We don’t make decisions about you based solely on automated processing that have legal or similarly significant effects.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>12. Deleting your data and your choices</h2>
        <p className="muted">
          <strong>Settings → Delete my data</strong> permanently deletes the data on that device and, if you’re signed in, your account, its passkeys, its cloud
          save, its backup and its copies in our daily backups from our servers, and cancels an active subscription. If the cancellation can’t be
          confirmed with our payment provider, nothing is deleted yet and you’re asked to try again. You can also follow the steps on{" "}
          <Link href="/delete-account">Delete your data</Link> or email <a href={supportMailto("Delete my Sentia account")}>{SUPPORT_EMAIL}</a>. Use{" "}
          <strong>Export JSON</strong> in Settings first if you want a copy. Stripe keeps payment records it must keep by law.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>13. Security</h2>
        <p className="muted">
          Data travels over HTTPS. Passwords, session tokens, codes and links are stored only as hashes. Push notification contents are encrypted so the push service can’t read them. Sign-ins are
          rate limited and lock after repeated failures. No system is perfectly secure, so please use a unique password, keep your devices locked, and use
          Remember me only on devices you own. If a breach affects your data, we will tell you as the law requires.
        </p>
      </section>

      <section className="stack gap-sm" id="children">
        <h2>14. Children’s privacy</h2>
        <p className="muted">
          Sentia is not for children under {MIN_AGE_FREE}, and we don’t knowingly collect personal information from children under 13, as the U.S. Children’s
          Online Privacy Protection Act (COPPA) requires. The app asks for no age-restricted data, and an account is optional. If you are 13 to 17, please use
          Sentia only with a parent or guardian’s permission; paid plans are for adults (18+). We don’t sell or share anyone’s data, including teens’. If you
          believe a child under 13 has given us personal information, email <a href={supportMailto("Child account")}>{SUPPORT_EMAIL}</a> and we will delete it
          promptly.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>15. The Android and iOS apps</h2>
        <p className="muted">
          The apps run the same code as the website. They ask for no device permissions beyond internet access and, if you turn on alerts, notifications (no
          location, contacts, camera, photos, microphone or advertising ID) and include no ad or tracking SDKs. Apple and Google may collect diagnostics about apps
          you install under their own policies.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>16. Where data is processed</h2>
        <p className="muted">
          Sentia is operated from the United States (Maryland). Our providers may process data in the United States and other countries where they operate.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>17. Changes and contact</h2>
        <p className="muted">
          If this policy changes, we will update the dates at the top and, for significant changes, tell signed-in users in the app or by email before the change
          applies. Questions or requests: <a href={supportMailto("Privacy question")}>{SUPPORT_EMAIL}</a> or <Link href="/support">Help &amp; support</Link>. See
          also the <Link href="/terms">Terms of Service</Link> and <Link href="/cookies">Cookies &amp; Local Storage</Link>.
        </p>
      </section>
    </LegalPage>
  );
}
