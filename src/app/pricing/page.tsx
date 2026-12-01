import type { Metadata } from "next";
import { assetPath } from "@/lib/asset";
import { pageMetadata } from "@/lib/site";
import { ACCOUNTS_ENABLED } from "@/lib/account-provider";
import { LandingHeader } from "@/components/landing-header";
import { SiteFooter } from "@/components/site-footer";
import { PricingView } from "@/components/pricing-view";

export const metadata: Metadata = pageMetadata("/pricing", {
  title: "Pricing",
  description: "Sentia plans: Free, Base ($4.99/mo) and Elite ($14.99/mo). Practice investing with play money and a coach that helps you build a real process. Cancel anytime.",
});

export default function PricingPage() {
  return (
    <main className="landing">
      <div className="hero-grid-bg" style={{ backgroundImage: `url(${assetPath("/hero-grid.svg")})` }} />
      <div className="container" style={{ position: "relative" }}>
        <LandingHeader accounts={ACCOUNTS_ENABLED} />
        <PricingView />
        <SiteFooter />
      </div>
    </main>
  );
}
