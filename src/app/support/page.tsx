import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { LEGAL_PAGES } from "@/lib/legal";
import { HelpChatLauncher } from "@/components/help-chat";
import { FAQS } from "@/lib/support-faq";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";

export const metadata: Metadata = pageMetadata("/support", {
  title: "Help & support",
  description: "Get help with Sentia, the paper-trading practice app: frequently asked questions, the Help chat, and how to contact support@sentiacoach.com.",
});

export default function SupportPage() {
  return (
    <LegalPage eyebrow="Help" title="Help & support" updated="December 1, 2026">
      <section className="stack gap-sm" aria-labelledby="contact-heading">
        <h2 id="contact-heading">Contact us</h2>
        <ul className="muted">
          <li>
            <strong>Email:</strong> <a href={supportMailto("Sentia support")}>{SUPPORT_EMAIL}</a>. We aim to reply within 3 business days.
          </li>
          <li>
            <strong>Help chat:</strong> tap <strong>Help</strong> in the corner of this page for quick answers, any time.
          </li>
          <li>
            <strong>In the app:</strong> tap <strong>Feedback</strong> in the menu to report a bug or share an idea.
          </li>
        </ul>
        <p className="small muted" style={{ margin: 0 }}>
          We will never ask for your password or a verification code.
        </p>
      </section>

      <section className="stack gap-sm" aria-labelledby="faq-heading">
        <h2 id="faq-heading">Frequently asked questions</h2>
        <p className="muted" style={{ margin: 0 }}>
          More answers, grouped by topic and searchable, are on the <Link href="/faq">FAQ page</Link>.
        </p>
        <div className="faq-list">
          {FAQS.map((f) => (
            <details key={f.id} id={f.id} className="faq-item">
              <summary>
                <span>{f.q}</span>
              </summary>
              <p className="muted">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="stack gap-sm" aria-labelledby="policies-heading">
        <h2 id="policies-heading">Policies</h2>
        <p className="muted">
          {LEGAL_PAGES.map((page) => (
            <span key={page.href}>
              <Link href={page.href}>{page.label}</Link> ·{" "}
            </span>
          ))}
          <Link href="/delete-account">Delete your data and account</Link>
        </p>
      </section>
      <HelpChatLauncher />
    </LegalPage>
  );
}
