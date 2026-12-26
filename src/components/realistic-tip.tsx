"use client";

// One-time tip on the Trade page (Dec 25, 2026): new accounts start with realistic mode on, so tell them once
// why a market order fills a little worse than the quote. Dismissal is kept in the saved state (achievements),
// so it never comes back on this account, on any device. Never shown when realistic mode is off or paused.
import Link from "next/link";
import { Info, X } from "lucide-react";
import { realisticTipText } from "@/lib/realistic";
import { showRealisticTip } from "@/lib/storage";
import { useApp } from "@/lib/store";

export function RealisticTip() {
  const { state, actions } = useApp();
  if (!state || !showRealisticTip(state)) return null;
  const { slippagePct, commission } = state.settings;
  return (
    <div className="realistic-tip small" role="note" data-testid="realistic-tip">
      <Info size={16} aria-hidden="true" />
      <span className="grow">
        {realisticTipText(slippagePct, commission)} Change it in{" "}
        <Link href="/app/settings#realistic" className="text-link" onClick={() => actions.dismissRealisticTip()}>
          Settings
        </Link>
        .
      </span>
      <button type="button" className="btn btn-icon btn-sm" onClick={() => actions.dismissRealisticTip()} aria-label="Dismiss tip">
        <X size={16} />
      </button>
    </div>
  );
}
