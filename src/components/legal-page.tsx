import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { assetPath } from "@/lib/asset";
import { SiteFooter } from "./site-footer";
import { LandingHeader } from "./landing-header";
import { ACCOUNTS_ENABLED } from "@/lib/account-provider";

/** Layout for static public pages (terms, privacy, subscriptions, disclaimer, acceptable use, cookies, accessibility), styled like the landing page. */
export function LegalPage({
  eyebrow,
  title,
  updated,
  effective,
  children,
}: {
  eyebrow: string;
  title: string;
  updated: string;
  /** Date the document takes effect (shown before "Last updated"). */
  effective?: string;
  children: ReactNode;
}) {
  return (
    <main className="landing">
      <div className="hero-grid-bg" style={{ backgroundImage: `url(${assetPath("/hero-grid.svg")})` }} />
      <div className="container" style={{ position: "relative" }}>
        <LandingHeader accounts={ACCOUNTS_ENABLED} />

        <article className="legal stack gap-lg animate-in">
          <div className="stack gap-sm">
            <Link href="/" className="small muted row gap-sm footer-link" style={{ width: "fit-content" }}>
              <ArrowLeft size={14} aria-hidden="true" /> Back to home
            </Link>
            <span className="eyebrow">{eyebrow}</span>
            <h1 className="display-xl">{title}</h1>
            <p className="small muted legal-dates">
              {effective ? <>Effective {effective} · </> : null}Last updated {updated}
            </p>
          </div>
          <div className="panel legal-body stack gap-md">{children}</div>
        </article>

        <SiteFooter />
      </div>
    </main>
  );
}
