import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE } from "@/lib/legal";

export const metadata: Metadata = pageMetadata("/accessibility", {
  title: "Accessibility",
  description: "Sentia aims to meet WCAG 2.2 Level AA. What we do, known limits, and how to tell us about a barrier.",
});

export default function AccessibilityPage() {
  return (
    <LegalPage eyebrow="Legal" title="Accessibility" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>Our goal</h2>
        <p className="muted">
          Everyone should be able to practice investing. Our goal is for the Sentia website and apps to meet the Web Content Accessibility Guidelines (WCAG) 2.2
          at Level AA. We are working toward that goal; we have not yet had an independent audit, so we don’t claim full conformance today.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>What we do</h2>
        <ul className="muted">
          <li>Use clear page structure with headings, landmarks and labelled form fields and buttons.</li>
          <li>Support keyboard navigation, visible focus, and the Escape key to close menus and dialogs.</li>
          <li>Offer light and dark themes and aim for readable color contrast.</li>
          <li>Respect your device’s “reduce motion” setting.</li>
          <li>Let text grow with browser zoom and reflow on small screens without sideways scrolling.</li>
          <li>Never rely on color alone for gains and losses: numbers carry a sign (+ or −).</li>
          <li>Support Face ID, Touch ID and passkeys so you can sign in without typing a password.</li>
          <li>Write in plain language, and aim to check new features for accessibility before release.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>Known limits</h2>
        <ul className="muted">
          <li>Some charts are visual only. We are working on text alternatives for them.</li>
          <li>Stripe’s checkout and billing pages and Google or Apple sign-in pages are run by those companies, under their own accessibility commitments.</li>
          <li>The Android and iOS apps are new; screen reader support there is still being tested.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>Tell us about a barrier</h2>
        <p className="muted">
          If anything in Sentia is hard to use with a screen reader, keyboard, magnifier, voice control or any other assistive technology, please email{" "}
          <a href={supportMailto("Accessibility")}>{SUPPORT_EMAIL}</a> with the subject “Accessibility”. Tell us the page, what you were trying to do, and the
          device and assistive technology you use. We aim to reply within 5 business days and will offer another way to get what you need while we fix it. You
          can also reach us through <Link href="/support">Help &amp; support</Link>.
        </p>
      </section>
    </LegalPage>
  );
}
