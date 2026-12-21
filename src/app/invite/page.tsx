import type { Metadata } from "next";
import { assetPath } from "@/lib/asset";
import { pageMetadata } from "@/lib/site";
import { ACCOUNTS_ENABLED } from "@/lib/account-provider";
import { LandingHeader } from "@/components/landing-header";
import { SiteFooter } from "@/components/site-footer";
import { InviteView } from "@/components/invite-view";

export const metadata: Metadata = {
  ...pageMetadata("/invite", {
    title: "You're invited to Sentia",
    description: "A friend invited you to Sentia: practice investing with play money and a coach. Get $5 off your first month of Elite.",
  }),
  robots: { index: false, follow: true },
};

export default function InvitePage() {
  return (
    <main className="landing">
      <div className="hero-grid-bg" style={{ backgroundImage: `url(${assetPath("/hero-grid.svg")})` }} />
      <div className="container" style={{ position: "relative" }}>
        <LandingHeader accounts={ACCOUNTS_ENABLED} />
        <InviteView />
        <SiteFooter />
      </div>
    </main>
  );
}
