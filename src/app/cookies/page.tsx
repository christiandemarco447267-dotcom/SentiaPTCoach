import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE } from "@/lib/legal";

export const metadata: Metadata = pageMetadata("/cookies", {
  title: "Cookies & Local Storage",
  description:
    "Sentia sets no cookies and has no advertising or tracking. This page lists every item Sentia keeps in your browser's local storage, session storage and offline cache, and why.",
});

type StorageRow = { name: string; where: string; category: string; purpose: string; kept: string };

/** Every item Sentia stores on your device (keys from src/lib/*: storage, sentia-accounts, coach-history, survey, analytics, theme…). */
const STORAGE_ROWS: StorageRow[] = [
  { name: "sentia.state.v2", where: "Local storage", category: "Essential", purpose: "Your practice portfolio, trades, theses, journal, watchlist, alerts, profile and settings", kept: "Until you delete it" },
  { name: "sentia.state.unreadable-backup", where: "Local storage", category: "Essential", purpose: "A safety copy if saved data ever can’t be read, so nothing is lost", kept: "Until you delete it" },
  { name: "sentia.acct.<account>.pending", where: "Local storage", category: "Essential", purpose: "Changes not yet saved to your cloud account (for example while offline)", kept: "Until saved or you sign out" },
  { name: "sentia.session", where: "Local or session storage", category: "Essential", purpose: "Keeps you signed in (a random token, not a cookie)", kept: "12 hours, or 30 days with Remember me" },
  { name: "sentia.verify-pending", where: "Local or session storage", category: "Essential", purpose: "Remembers an email confirmation in progress", kept: "Until confirmed or cancelled" },
  { name: "sentia.emailForSignIn", where: "Local storage", category: "Essential", purpose: "Your email while finishing a sign-in or reset link", kept: "Until the link is used" },
  { name: "sentia.reauthNotice", where: "Session storage", category: "Essential", purpose: "Shows a one-time “signed in again” notice", kept: "Until the tab closes" },
  { name: "sentia.guest", where: "Local storage", category: "Essential", purpose: "Remembers that you chose to use Sentia without an account", kept: "Until you sign in or delete it" },
  { name: "sentia.coach.history.v1:<scope>", where: "Local storage", category: "Functional", purpose: "Your Ask Sentia conversation (one per device or account)", kept: "Until you clear the chat" },
  { name: "sentia.passkey-device.<account>", where: "Local storage", category: "Functional", purpose: "Which passkey belongs to this device, for Face ID / Touch ID sign-in", kept: "Until you remove the passkey" },
  { name: "sentia.device-id", where: "Local storage", category: "Essential", purpose: "A random ID for this browser, so Sentia can tell your devices apart for signed-in devices, sign-in alerts and trusted devices (the server keeps only a hash)", kept: "Until you clear site data" },
  { name: "sentia.passkey-snooze", where: "Local storage", category: "Functional", purpose: "Remembers “Not now” on the add-a-passkey prompt for 30 days", kept: "30 days per account" },
  { name: "sentia.passkey-offered", where: "Local storage", category: "Functional", purpose: "Remembers we already offered to set up Face ID / Touch ID", kept: "Until you delete it" },
  { name: "sentia.theme", where: "Local storage", category: "Preference", purpose: "Light or dark theme", kept: "Until you change it" },
  { name: "sentia.analytics.v1", where: "Local storage", category: "Preference", purpose: "Your choice about anonymous usage counts (off unless you opt in)", kept: "Until you change it" },
  { name: "sentia.firstSeen.v1", where: "Local storage", category: "Functional", purpose: "When you first opened Sentia, so the one-time survey appears about a week later", kept: "Until you delete it" },
  { name: "sentia.survey.v1", where: "Local storage", category: "Functional", purpose: "Whether you answered or dismissed the one-time survey", kept: "Until you delete it" },
  { name: "sentia.disciplineWhy.v1", where: "Local storage", category: "Functional", purpose: "Explains what changed in your Discipline Score since last time", kept: "Until you delete it" },
  { name: "sentia-shell-* and sentia-assets-*", where: "Cache storage (service worker)", category: "Essential", purpose: "An offline copy of the app’s own files so it opens without a connection", kept: "Replaced on each app update" },
  { name: "Push subscription (Elite)", where: "Your browser’s push settings", category: "Functional (with permission)", purpose: "Lets Sentia send price alerts when it’s closed", kept: "Until you turn alerts off or revoke permission" },
];

export default function CookiesPage() {
  return (
    <LegalPage eyebrow="Legal" title="Cookies & Local Storage" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>The short version</h2>
        <ul className="muted">
          <li>
            <strong>Sentia sets no cookies.</strong> There are no advertising cookies, tracking pixels, social-media trackers or third-party analytics.
          </li>
          <li>
            Sentia stores your practice data and settings on your own device, using your browser’s <code>localStorage</code>, <code>sessionStorage</code> and
            offline cache (or the app’s private storage on Android and iOS). This is how the app works without an account.
          </li>
          <li>Anonymous usage counts are off unless you opt in, and they don’t use cookies or IDs.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>1. Categories</h2>
        <ul className="muted">
          <li>
            <strong>Essential</strong>: needed for the app to work, keep you signed in, or keep your data safe. These can’t be switched off inside Sentia, but you
            can delete them at any time (see section 4).
          </li>
          <li>
            <strong>Functional</strong>: remember things that make the app nicer to use, such as your coach conversation or a one-time prompt.
          </li>
          <li>
            <strong>Preference</strong>: remember choices you made, such as theme and whether to send usage counts.
          </li>
          <li>
            <strong>Analytics (opt-in)</strong>: Settings → Usage statistics. When on, Sentia sends page names and a few named events to our server, which adds
            them to anonymous daily totals. Nothing is stored on your device for this except your choice.
          </li>
          <li>
            <strong>Advertising</strong>: none. Sentia has no advertising of any kind.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm" id="list">
        <h2>2. Everything Sentia stores on your device</h2>
        <div className="legal-table-wrap">
          <table className="legal-table">
            <colgroup>
              <col style={{ width: "27%" }} />
              <col style={{ width: "15%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "26%" }} />
              <col style={{ width: "18%" }} />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Where</th>
                <th scope="col">Category</th>
                <th scope="col">Purpose</th>
                <th scope="col">How long</th>
              </tr>
            </thead>
            <tbody>
              {STORAGE_ROWS.map((row) => (
                <tr key={row.name}>
                  <td>
                    <code>{row.name}</code>
                  </td>
                  <td>{row.where}</td>
                  <td>{row.category}</td>
                  <td>{row.purpose}</td>
                  <td>{row.kept}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          Names with <code>&lt;account&gt;</code> or <code>&lt;scope&gt;</code> include an internal account ID or “guest”. Older versions of the app used names
          starting with <code>trellis.</code> or <code>ainvestpro.</code>; Delete my data removes those too.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>3. Other websites Sentia opens</h2>
        <p className="muted">
          When you pay, Sentia sends you to Stripe’s checkout and billing pages, and when you sign in with Google or Apple, to their pages. Those sites may set
          their own cookies (for example, Stripe uses cookies to prevent fraud) under their own policies. Sentia doesn’t control or read them.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>4. Your choices</h2>
        <ul className="muted">
          <li>Turn usage counts on or off in Settings → Usage statistics.</li>
          <li>Turn price alerts off in the app, or revoke notification permission in your browser or phone settings.</li>
          <li>
            Settings → <strong>Delete my data</strong> removes every Sentia item listed above from this device (and your account, if signed in). See{" "}
            <Link href="/delete-account">Delete your data</Link>.
          </li>
          <li>You can also clear site data in your browser settings. Doing so deletes your practice data on that device unless it’s in your cloud save.</li>
          <li>
            Global Privacy Control signals are honored. Since Sentia doesn’t sell, share or advertise, there is nothing extra to switch off. See the{" "}
            <Link href="/privacy#no-sale">Privacy Policy</Link>.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>5. Changes and contact</h2>
        <p className="muted">
          If we add a new kind of storage, we will update this page first. Questions: <a href={supportMailto("Cookies question")}>{SUPPORT_EMAIL}</a>.
        </p>
      </section>
    </LegalPage>
  );
}
