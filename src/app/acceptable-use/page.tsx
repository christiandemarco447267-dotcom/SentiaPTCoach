import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE } from "@/lib/legal";

export const metadata: Metadata = pageMetadata("/acceptable-use", {
  title: "Acceptable Use Policy",
  description: "What you may and may not do with Sentia, its AI coach, Help chat, feedback and (when they launch) leagues.",
});

export default function AcceptableUsePage() {
  return (
    <LegalPage eyebrow="Legal" title="Acceptable Use Policy" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>Why we have this policy</h2>
        <p className="muted">
          Sentia is a place to practice investing safely. This policy keeps it safe, fair and affordable to run. It is part of the{" "}
          <Link href="/terms">Terms of Service</Link> and applies to the website, the apps, the API, the AI coach, the Help chat, feedback, surveys and (when they
          launch) leagues.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>1. Be lawful and respectful</h2>
        <p className="muted">Don’t:</p>
        <ul className="muted">
          <li>break any law or help anyone else break one;</li>
          <li>harass, bully, threaten, impersonate, defame or harm anyone;</li>
          <li>
            post or send unlawful, hateful, sexually explicit, violent or abusive content, including in feedback, display names, league names or the AI
            features;
          </li>
          <li>share someone else’s personal information without their permission;</li>
          <li>upload or send content that infringes someone’s copyright, trademark or other rights.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>2. Keep Sentia secure</h2>
        <p className="muted">Don’t:</p>
        <ul className="muted">
          <li>try to get into accounts, systems or data that aren’t yours, or share your account with others;</li>
          <li>test, scan or probe Sentia’s security without our written permission (see “Reporting security problems” below);</li>
          <li>upload malware or anything meant to damage, disable or spy on devices or systems;</li>
          <li>overload or disrupt the service, or get around rate limits, plan limits, email verification, fair-use limits or other protections;</li>
          <li>reverse-engineer the API or use it outside the Sentia apps, except as the published open-source license allows for the code itself.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>3. No scraping or bulk automation</h2>
        <p className="muted">
          Don’t scrape Sentia, collect its market data, or use bots, scripts or other automated tools to create accounts, send requests, post feedback or ask the
          AI features questions, except as the app itself does. Don’t resell or redistribute Sentia or its data.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>4. Use the AI features responsibly</h2>
        <p className="muted">Don’t:</p>
        <ul className="muted">
          <li>try to make the AI coach or Help chat ignore their rules, reveal hidden instructions, or produce harmful, illegal or misleading content;</li>
          <li>use the AI features for anything other than learning about investing and using Sentia;</li>
          <li>enter passwords, one-time codes, government ID numbers, bank details or other sensitive information;</li>
          <li>present AI answers as professional advice or as written by a person.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>5. No real-money activity or advice-giving</h2>
        <p className="muted">Don’t use Sentia to:</p>
        <ul className="muted">
          <li>give other people investment advice, or run a paid trading course, signal service or newsletter based on Sentia;</li>
          <li>run contests, pools, bets or leagues with real money or prizes;</li>
          <li>promote securities, cryptocurrencies, pump-and-dump schemes, “get rich quick” offers or any other scheme;</li>
          <li>advertise, spam or sell anything to other users.</li>
        </ul>
      </section>

      <section className="stack gap-sm">
        <h2>6. What happens if this policy is broken</h2>
        <p className="muted">
          Depending on how serious it is, we may remove content, limit features, suspend or close the account, and report illegal activity to the authorities.
          Where reasonable we will tell you first and explain why. If you think we made a mistake, email us and we will review it.
        </p>
      </section>

      <section className="stack gap-sm" id="report">
        <h2>7. Reporting abuse and security problems</h2>
        <p className="muted">
          To report abuse, content that breaks this policy, or a security vulnerability, email <a href={supportMailto("Abuse or security report")}>{SUPPORT_EMAIL}</a>{" "}
          with the subject “Abuse or security report”. If you find a security problem, please tell us privately, give us reasonable time to fix it, don’t access
          more data than you need to show the problem, and don’t harm other users. We won’t pursue good-faith researchers who follow these rules. Copyright
          complaints follow the <Link href="/terms#copyright">DMCA process</Link> in the Terms.
        </p>
      </section>
    </LegalPage>
  );
}
