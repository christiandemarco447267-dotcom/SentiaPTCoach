"use client";

import Link from "next/link";
import { Scale, X } from "lucide-react";
import { formatShareCount, formatShares } from "@/lib/format";
import { useApp } from "@/lib/store";
import { trimCardPlan, trimCardTitle, trimSellHref } from "@/lib/starter-trim";

/**
 * Dec 29, 2026: accounts that traded VTI or are in a league keep their VTI (nothing is sold for them);
 * when VTI is over the 20% sizing guide they get this one-time card on Home and Insights instead.
 * The button opens Trade with a Sell of the exact shares filled in.
 */
export function TrimCard() {
  const { state, quotes, actions } = useApp();
  if (!state) return null;
  const plan = trimCardPlan(state, quotes);
  if (!plan) return null;
  return (
    <div className="panel starter-banner row wrap gap-md" role="region" aria-label="Trim VTI to the sizing guide" data-testid="trim-card">
      <span className="tour-icon" aria-hidden="true">
        <Scale size={20} />
      </span>
      <div className="stack grow" style={{ gap: 2, minWidth: 220 }}>
        <strong data-testid="trim-card-title">{trimCardTitle(plan)}</strong>
        <span className="small muted">
          Selling {formatShareCount(plan.shares)} brings it to the new 20% sizing guide. Nothing is sold unless you place the order.
        </span>
      </div>
      <div className="row wrap gap-sm banner-actions">
        <Link href={trimSellHref(plan.shares)} className="btn btn-primary" data-testid="trim-card-sell">
          Sell {formatShares(plan.shares)} VTI
        </Link>
        <button type="button" className="btn" onClick={() => actions.dismissTrimCard()}>
          Not now
        </button>
      </div>
      <button type="button" className="btn btn-icon btn-sm starter-close" onClick={() => actions.dismissTrimCard()} aria-label="Dismiss the trim VTI card">
        <X size={16} />
      </button>
    </div>
  );
}
