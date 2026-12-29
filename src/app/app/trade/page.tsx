import type { Metadata } from "next";
import { pageMetadata } from "@/lib/site";
import { Suspense } from "react";
import { TradeView } from "@/components/trade-view";
import { Loading, PageHeader } from "@/components/ui";

export const metadata: Metadata = pageMetadata("/app/trade", {
  title: "Trade",
  description: "Practice buying and selling stocks with play money, with a pre-trade checklist.",
});

/** The title is the same for everyone, so it is part of the static HTML (drawn before any script runs). */
const TRADE_SUBTITLE = "Simulated buy & sell. Cash moves, cost basis averages, gains realize on sale.";

export default function TradePage() {
  return (
    <div className="stack gap-lg animate-in">
      <PageHeader title="Trade" subtitle={TRADE_SUBTITLE} />
      <Suspense fallback={<Loading header={false} variant="trade" />}>
        <TradeView />
      </Suspense>
    </div>
  );
}
