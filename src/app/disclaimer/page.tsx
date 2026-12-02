import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { SUPPORT_EMAIL, supportMailto } from "@/lib/support";
import { LEGAL_EFFECTIVE_DATE, LEGAL_UPDATED_DATE } from "@/lib/legal";

export const metadata: Metadata = pageMetadata("/disclaimer", {
  title: "Financial & Market Data Disclaimer",
  description:
    "Sentia is a paper-trading simulator that uses play money. It is not investment advice, not an investment adviser and not a broker-dealer. Market data may be delayed or wrong, simulated results are hypothetical, and the AI coach can be wrong.",
});

export default function DisclaimerPage() {
  return (
    <LegalPage eyebrow="Legal" title="Financial & Market Data Disclaimer" updated={LEGAL_UPDATED_DATE} effective={LEGAL_EFFECTIVE_DATE}>
      <section className="stack gap-sm">
        <h2>1. Play money only</h2>
        <p className="muted">
          Every balance, trade, gain and loss in Sentia is simulated. There is no real money to deposit, win, lose or cash out, and Sentia never connects to a
          brokerage account or places a real order. A paid plan buys access to software features only; it never buys securities or any other investment.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>2. Not investment advice</h2>
        <p className="muted">
          Sentia is educational software for practicing an investing process. Its coach, insights, scores, Bias Radar, Discipline Score, lessons, Legends,
          examples, alerts and prices are for learning only. They are not investment, financial, tax, accounting or legal advice, and they are not a
          recommendation that any security, portfolio, transaction or strategy is right for you. Sentia does not know your full financial situation, goals or
          risk tolerance. Talk to a licensed professional before making real investment decisions.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>3. Not an investment adviser or broker-dealer</h2>
        <p className="muted">
          Sentia and its operator, Christian DeMarco, are not registered as an investment adviser with the U.S. Securities and Exchange Commission or any state,
          are not a broker-dealer or member of FINRA or SIPC, and are not a bank. Sentia does not manage money, hold customer funds or securities, or execute
          trades. Educational content is general and impersonal, and is offered to everyone on the same terms.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>4. No offer to buy or sell securities</h2>
        <p className="muted">
          Nothing in Sentia is an offer to sell, or a solicitation of an offer to buy, any security, fund, cryptocurrency or other financial product, in any
          place. Ticker symbols, company names and logos appear only to make the practice realistic; their appearance is not an endorsement, and we have no
          relationship with those companies.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>5. Market data may be delayed or wrong</h2>
        <p className="muted">
          Prices come from third-party providers (Finnhub, with Yahoo Finance as a backup). They may be delayed (often by 15 minutes or more), incomplete,
          adjusted or simply wrong, and they may stop updating without warning. When live prices can’t be reached, Sentia shows simulated prices labelled{" "}
          <strong>Demo</strong>. Historical data in Time Machine may contain errors and gaps. Market data is provided “as is”, without any warranty, and must never
          be used to make real trades. We and our data providers are not liable for errors, delays or interruptions in market data.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>6. Simulated results are hypothetical</h2>
        <p className="muted">
          Results in Sentia are hypothetical. They have inherent limits and are not indicative of real results. Simulated trades don’t involve financial risk, so
          they can’t reflect the effect of fear, greed or other pressures of real trading. Simulated fills ignore or only estimate real-world factors such as
          commissions, fees, taxes, bid-ask spreads, slippage, liquidity, partial fills, trading halts and market impact. Many strategies that look good in a
          simulation or a replay of past markets lose money in real life. <strong>Past performance, real or simulated, does not guarantee future results.</strong>{" "}
          Real investing involves risk, including the possible loss of all the money you invest.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>7. The AI coach can be wrong</h2>
        <p className="muted">
          Ask Sentia and the Help chat use artificial intelligence to write answers. AI can make mistakes, state things confidently that are false, miss
          important context, or give out-of-date information. It does not know your full situation and does not check its answers with a human. Treat every
          AI answer as a starting point for your own learning, and verify anything important with reliable sources or a licensed professional.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>8. Scores, badges and leagues</h2>
        <p className="muted">
          Discipline Scores, report cards, badges, challenges and (when they launch) leagues measure practice habits inside Sentia. They are not a rating of
          your skill as an investor, have no cash value, and carry no prizes.
        </p>
      </section>

      <section className="stack gap-sm">
        <h2>9. Your responsibility</h2>
        <p className="muted">
          You alone are responsible for any real-world financial decision you make, even if you practiced it in Sentia. To the extent the law allows, we are not
          liable for any loss that results from relying on Sentia. The <Link href="/terms">Terms of Service</Link> contain the full warranty disclaimer and
          limit of liability.
        </p>
      </section>

      <p className="small muted">
        Questions: <a href={supportMailto("Disclaimer question")}>{SUPPORT_EMAIL}</a>. See also the <Link href="/terms">Terms of Service</Link> and{" "}
        <Link href="/privacy">Privacy Policy</Link>.
      </p>
    </LegalPage>
  );
}
