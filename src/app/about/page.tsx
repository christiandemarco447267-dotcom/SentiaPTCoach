import type { Metadata } from "next";
import Link from "next/link";
import { pageMetadata } from "@/lib/site";
import { LegalPage } from "@/components/legal-page";
import { ABOUT_CONTACT_EMAIL, FOUNDER_HEADING, FOUNDER_TEXT } from "@/lib/about";

export const metadata: Metadata = pageMetadata("/about", {
  title: "About",
  description:
    "Sentia is a paper-trading coach that builds trading discipline with play money: plan each trade, keep a journal, get weekly report cards, practice with realistic fills and compare with friends in leagues. Built by Christian DeMarco.",
});

export default function AboutPage() {
  return (
    <LegalPage eyebrow="About" title="About Sentia" updated="December 28, 2026">
      <section className="stack gap-sm" aria-labelledby="about-what">
        <h2 id="about-what">What Sentia is, and why it exists</h2>
        <p className="muted">
          Sentia is a paper-trading coach. You practice buying and selling US stocks and funds with play money, and Sentia helps you build the
          habits that matter more than any single trade: having a plan, writing down why, sizing sensibly and reviewing what happened.
        </p>
        <p className="muted">
          Most people learn to trade by risking real money first. Sentia flips that: build the discipline first, with nothing at stake.
        </p>
        <ul className="muted">
          <li>
            <strong>A plan for every trade:</strong> an investment thesis and a quick pre-trade checklist (why, target, exit, risk).
          </li>
          <li>
            <strong>A trade journal</strong> with post-trade reviews, so lessons stick.
          </li>
          <li>
            <strong>A Discipline Score and weekly report cards</strong> that grade your process, plus a daily check-in and plan streak.
          </li>
          <li>
            <strong>Realistic fills:</strong> Realistic mode adds market-order slippage and an optional commission, so results look more like a
            real account.
          </li>
          <li>
            <strong>Friend leagues</strong> ranked on discipline first, then 30-day return.
          </li>
          <li>
            <strong>An AI coach</strong> (Ask Sentia) that explains ideas and reviews your practice, plus Time Machine (Elite) to replay real
            market history.
          </li>
        </ul>
      </section>

      <section className="stack gap-sm" aria-labelledby="about-how">
        <h2 id="about-how">How it works</h2>
        <ol className="muted">
          <li>
            <strong>Pick your play-money account size</strong>, from $1,000 to $1,000,000.
          </li>
          <li>
            <strong>Plan, then trade</strong> with market, limit and stop orders at real market prices (which can be delayed).
          </li>
          <li>
            <strong>Review:</strong> check in after each market day, keep your journal and read your weekly report card.
          </li>
          <li>
            <strong>Keep improving:</strong> compare runs, ask the coach, and see how your discipline stacks up in a league with friends.
          </li>
        </ol>
        <p className="muted" style={{ margin: 0 }}>
          The core app is free. See <Link href="/pricing">Pricing</Link> for the optional plans, and the <Link href="/faq">FAQ</Link> for details.
        </p>
      </section>

      <section className="stack gap-sm" aria-labelledby="about-not">
        <h2 id="about-not">What Sentia is not</h2>
        <ul className="muted">
          <li>Not a brokerage: Sentia can&apos;t place real trades or hold your money.</li>
          <li>No real money: every balance and trade is simulated, with nothing to deposit or withdraw.</li>
          <li>Not investment advice: nothing in Sentia tells you what to buy or sell.</li>
        </ul>
        <p className="muted" style={{ margin: 0 }}>
          Read the <Link href="/terms">Terms of Service</Link>, the <Link href="/privacy">Privacy Policy</Link> and the{" "}
          <Link href="/disclaimer">Disclaimer</Link>.
        </p>
      </section>

      <section className="stack gap-sm" aria-labelledby="about-founder">
        <h2 id="about-founder">{FOUNDER_HEADING}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {FOUNDER_TEXT}
        </p>
      </section>

      <section className="stack gap-sm" aria-labelledby="about-contact">
        <h2 id="about-contact">Contact</h2>
        <p className="muted" style={{ margin: 0 }}>
          Questions, ideas or feedback: <a href={`mailto:${ABOUT_CONTACT_EMAIL}?subject=${encodeURIComponent("About Sentia")}`}>{ABOUT_CONTACT_EMAIL}</a>.
        </p>
      </section>
    </LegalPage>
  );
}
