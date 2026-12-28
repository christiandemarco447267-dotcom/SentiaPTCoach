import type { Metadata } from "next";
import Link from "next/link";
import { pageMetadata } from "@/lib/site";
import { LegalPage } from "@/components/legal-page";
import { FaqBrowser } from "@/components/faq-browser";
import { HelpChatLauncher } from "@/components/help-chat";
import { allFaqEntries, FAQ_CONTACT_EMAIL, FAQ_SECTIONS, FAQ_UPDATED, faqJsonLd, jsonLdScript } from "@/lib/faq";

export const metadata: Metadata = pageMetadata("/faq", {
  title: "FAQ",
  description:
    "Answers about Sentia, the paper-trading coach: play money only, plans and prices, where prices come from, orders and market hours, Realistic mode, leagues, the AI coach, syncing, privacy and deleting your account.",
});

export default function FaqPage() {
  const count = allFaqEntries().length;
  return (
    <LegalPage eyebrow="Help" title="Frequently asked questions" updated={FAQ_UPDATED}>
      {/* Inline JSON data block (not executed); allowed by the site CSP as is. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(faqJsonLd()) }} />
      <p className="muted" style={{ margin: 0 }}>
        {count} quick answers about practicing with Sentia. Can&apos;t find yours? Email{" "}
        <a href={`mailto:${FAQ_CONTACT_EMAIL}?subject=${encodeURIComponent("Sentia question")}`}>{FAQ_CONTACT_EMAIL}</a> or see{" "}
        <Link href="/support">Help &amp; support</Link>.
      </p>
      <FaqBrowser sections={FAQ_SECTIONS} />
      <HelpChatLauncher />
    </LegalPage>
  );
}
