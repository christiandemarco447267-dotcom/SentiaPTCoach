"use client";

// Settings → Realistic mode (Dec 25, 2026; on for new accounts, $0 commission + 0.05% slippage): a commission on every new trade and
// slippage on market orders. Locked while the account is in a friend league (see lib/realistic.ts).
import { useState } from "react";
import { Scale } from "lucide-react";
import { clampCommission, clampSlippage } from "@/lib/realistic";
import { formatCurrency } from "@/lib/format";
import { useApp } from "@/lib/store";
import { LIMITS } from "@/lib/validation";
import { Panel } from "./ui";

export function RealisticSettings() {
  const { state, actions } = useApp();
  const [fee, setFee] = useState<string | null>(null);
  const [slip, setSlip] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  if (!state) return null;
  const { realisticMode, commission, slippagePct } = state.settings;
  const locked = state.leagues.length > 0;

  const run = (fn: () => void, ok: string) => {
    setError("");
    setSaved("");
    try {
      fn();
      setSaved(ok);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That change couldn't be saved.");
    }
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const f = fee === null ? commission : Number(fee);
    const s = slip === null ? slippagePct : Number(slip);
    if (!Number.isFinite(f) || f < 0 || f > LIMITS.commissionMax) {
      setError(`Commission must be between $0 and ${formatCurrency(LIMITS.commissionMax)}.`);
      return;
    }
    if (!Number.isFinite(s) || s < 0 || s > LIMITS.slippageMaxPct) {
      setError(`Slippage must be between 0% and ${LIMITS.slippageMaxPct}%.`);
      return;
    }
    run(() => {
      actions.updateRealistic({ commission: clampCommission(f), slippagePct: clampSlippage(s) });
      setFee(null);
      setSlip(null);
    }, "Saved. New trades use these costs.");
  };

  return (
    <Panel className="stack gap-md realistic-settings">
      <span id="realistic" className="row gap-sm" style={{ scrollMarginTop: 80 }}>
        <Scale size={18} /> <strong>Realistic mode</strong>
      </span>
      <div className="switch-row">
        <span className="stack" style={{ gap: 2 }}>
          <span>Add trading costs</span>
          <span className="small muted">
            Each new trade pays a commission, and market orders fill slightly worse than the quote, like at a real broker. Trades you already made don&apos;t change.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={realisticMode}
          aria-label="Realistic mode"
          className="switch"
          disabled={locked}
          onClick={() => run(() => actions.updateRealistic({ realisticMode: !realisticMode }), realisticMode ? "Realistic mode is off for new trades." : "Realistic mode is on for new trades.")}
        />
      </div>
      {locked ? (
        <span className="small muted" role="note">
          {realisticMode ? "Paused while you're in a friend league: league trades have no costs, so everyone trades on the same terms." : "Can't be turned on while you're in a friend league, so everyone trades on the same terms."} Leave your leagues to change it.
        </span>
      ) : null}
      {realisticMode && !locked ? (
        <form className="stack gap-sm" onSubmit={save} noValidate>
          <div className="row gap-md wrap">
            <label className="field" style={{ minWidth: 140 }}>
              <span className="small">Commission per trade ($)</span>
              <input
                className="input"
                inputMode="decimal"
                aria-describedby="realistic-hint"
                value={fee ?? String(commission)}
                onChange={(e) => setFee(e.target.value.slice(0, 6))}
              />
            </label>
            <label className="field" style={{ minWidth: 140 }}>
              <span className="small">Market-order slippage (%)</span>
              <input
                className="input"
                inputMode="decimal"
                aria-describedby="realistic-hint"
                value={slip ?? String(slippagePct)}
                onChange={(e) => setSlip(e.target.value.slice(0, 6))}
              />
            </label>
          </div>
          <span id="realistic-hint" className="small muted">
            Commission $0 to {formatCurrency(LIMITS.commissionMax)} (default {formatCurrency(LIMITS.commissionDefault)}). Slippage 0% to {LIMITS.slippageMaxPct}% (default {LIMITS.slippageDefaultPct}%); limit and stop orders pay only the commission.
          </span>
          <button type="submit" className="btn btn-sm" style={{ width: "fit-content" }}>
            Save costs
          </button>
        </form>
      ) : null}
      {error ? <span className="small loss" role="alert">{error}</span> : null}
      {saved && !error ? <span className="small muted" role="status">{saved}</span> : null}
    </Panel>
  );
}
