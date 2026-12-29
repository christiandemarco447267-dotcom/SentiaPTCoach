"use client";

import { useState } from "react";
import { Columns3, History, Scale } from "lucide-react";
import { accountSizeLong, isValidAccountSize, starterPositions } from "@/lib/account-size";
import { formatCurrency, formatDate, formatNumber, formatPercent } from "@/lib/format";
import { startingSizeOf } from "@/lib/storage";
import { useApp } from "@/lib/store";
import type { PastRun } from "@/lib/types";
import { AccountSizePicker } from "./account-size-picker";
import { Dialog } from "./dialog";
import { Panel } from "./ui";
import { RunCompare } from "./run-compare";
import { LIMITS } from "@/lib/validation";

/**
 * Settings → Account size (Dec 25, 2026): the current run's starting size, "Change account size"
 * (starts a new run; the current one is kept under Past runs), and the past runs themselves.
 */
export function AccountSizePanel() {
  const { state, summary, actions, sync } = useApp();
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<number | null>(null);
  const [starter, setStarter] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [comparing, setComparing] = useState(false);
  if (!state) return null;

  const currentSize = startingSizeOf(state);
  const runNo = state.pastRuns.length + 1;
  const openOrders = state.orders.filter((o) => o.status === "open").length;
  const cloud = sync.mode === "cloud";
  const starterFits = size !== null && starterPositions(size).length > 0;
  const full = state.pastRuns.length >= LIMITS.maxPastRuns;

  const begin = () => {
    setSize(currentSize !== null && isValidAccountSize(currentSize) ? currentSize : null);
    setStarter(false);
    setError("");
    setDone("");
    setOpen(true);
  };

  const confirm = () => {
    if (size === null) return;
    try {
      actions.changeAccountSize(size, { starter: starter && starterFits, endValue: summary?.total ?? null });
      setOpen(false);
      setDone(`New run started with ${accountSizeLong(size)}. Your previous run is saved below under Past runs.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work. Nothing was changed.");
    }
  };

  return (
    <Panel className="stack gap-md">
      <div className="row between wrap gap-sm">
        <span className="row gap-sm">
          <Scale size={18} /> <strong>Account size</strong>
        </span>
        <button type="button" className="btn btn-sm" onClick={begin}>
          Change account size
        </button>
      </div>
      <span className="small muted">
        {currentSize !== null ? (
          <>
            Run {runNo} started with <strong>{accountSizeLong(currentSize)}</strong>.
          </>
        ) : (
          <>Run {runNo}. This account started before Sentia recorded a starting size.</>
        )}{" "}
        Returns, the S&amp;P 500 comparison, report cards and league standings are measured in percent, so they compare fairly at any size.
      </span>
      {done ? (
        <span className="form-ok" role="status">
          {done}
        </span>
      ) : null}

      {state.pastRuns.length ? (
        <div className="stack gap-sm">
          <div className="row between wrap gap-sm">
            <span className="row gap-sm eyebrow">
              <History size={14} /> Past runs
            </span>
            <button type="button" className="btn btn-sm" aria-expanded={comparing} aria-controls="run-compare" onClick={() => setComparing((v) => !v)}>
              <Columns3 size={15} /> {comparing ? "Hide comparison" : "Compare runs"}
            </button>
          </div>
          {comparing ? (
            <div id="run-compare">
              <RunCompare state={state} currentValue={summary?.total ?? null} />
            </div>
          ) : null}
          {[...state.pastRuns].reverse().map((run) => (
            <PastRunCard key={run.id} run={run} number={state.pastRuns.indexOf(run) + 1} />
          ))}
        </div>
      ) : null}

      <Dialog open={open} onClose={() => setOpen(false)} labelledBy="resize-title" describedBy="resize-desc">
        <h2 id="resize-title" style={{ fontSize: "1.25rem", margin: 0 }}>
          Change account size
        </h2>
        <p id="resize-desc" className="small muted" style={{ margin: 0 }}>
          Starts a new practice run at the size you pick. Your current run (trades, journal, theses, performance and report cards) is saved as
          Past run {runNo} and stays viewable here.
          {openOrders ? ` Your ${openOrders} open order${openOrders === 1 ? " is" : "s are"} canceled.` : ""} Profile, settings, watchlist, alerts,
          badges and leagues stay.
          {full ? ` You already have ${LIMITS.maxPastRuns} past runs, so the oldest one is removed.` : ""}
          {cloud ? " This replaces the run saved to your account." : ""}
        </p>
        <span id="resize-pick" className="small">
          <strong>New starting size</strong>
        </span>
        <AccountSizePicker value={size} onChange={setSize} labelledBy="resize-pick" />
        <label className="check-row small">
          <input type="checkbox" checked={starter && starterFits} disabled={!starterFits} onChange={(e) => setStarter(e.target.checked)} />
          <span>
            Start with sample index funds (about 35%: 20% VTI, 8% VXUS, 7% BND){!starterFits && size !== null ? " — not available at this size, so it starts as cash" : ""}.
            Otherwise the whole amount starts as cash.
          </span>
        </label>
        {error ? (
          <span className="form-error" role="alert">
            {error}
          </span>
        ) : null}
        <div className="row between wrap gap-sm banner-actions">
          <button type="button" className="btn" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={size === null} onClick={confirm}>
            {size === null ? "Pick a size" : `Start new run with ${accountSizeLong(size)}`}
          </button>
        </div>
      </Dialog>
    </Panel>
  );
}

function PastRunCard({ run, number }: { run: PastRun; number: number }) {
  const ahead = run.returnPct !== null && run.spyReturnPct !== null ? run.returnPct - run.spyReturnPct : null;
  const lessons = run.transactions.concat(run.journal).filter((t) => t.review?.lesson).slice(-5);
  return (
    <details className="past-run">
      <summary>
        <span className="stack" style={{ gap: 2 }}>
          <strong>
            Run {number}
            {run.startingSize !== null ? ` · ${accountSizeLong(run.startingSize)}` : ""}
          </strong>
          <span className="small muted">
            {formatDate(run.startedAt)} – {formatDate(run.endedAt)} ·{" "}
            {run.returnPct !== null ? (
              <span className={run.returnPct >= 0 ? "gain" : "loss"}>{formatPercent(run.returnPct, true)}</span>
            ) : (
              "return not recorded"
            )}
            {run.spyReturnPct !== null ? ` vs S&P 500 ${formatPercent(run.spyReturnPct, true)}` : ""} · {formatNumber(run.trades)} trade
            {run.trades === 1 ? "" : "s"}
          </span>
        </span>
      </summary>
      <div className="stack gap-sm" style={{ marginTop: 8 }}>
        <span className="small">
          Ended at {run.endValue !== null ? formatCurrency(run.endValue) : "—"} · realized {formatCurrency(run.realized)}
          {ahead !== null ? ` · ${ahead >= 0 ? "ahead of" : "behind"} the S&P 500 by ${Math.abs(ahead).toFixed(2)} points` : ""}
        </span>
        {run.holdings.length ? (
          <span className="small muted">Held at the end: {run.holdings.map((h) => `${h.symbol} (${formatNumber(h.shares)})`).join(", ")}</span>
        ) : null}
        {run.theses.length ? (
          <div className="stack" style={{ gap: 2 }}>
            <span className="small">
              <strong>Theses</strong>
            </span>
            {run.theses.map((t) => (
              <span key={t.id} className="small muted">
                {t.symbol}: {t.title}
              </span>
            ))}
          </div>
        ) : null}
        {lessons.length ? (
          <div className="stack" style={{ gap: 2 }}>
            <span className="small">
              <strong>Journal lessons</strong>
            </span>
            {lessons.map((t) => (
              <span key={t.id} className="small muted">
                {t.symbol}: {t.review?.lesson}
              </span>
            ))}
          </div>
        ) : null}
        {run.transactions.length ? (
          <div className="stack" style={{ gap: 2 }}>
            <span className="small">
              <strong>Last trades</strong>
            </span>
            {run.transactions
              .filter((t) => t.type === "buy" || t.type === "sell")
              .slice(-8)
              .reverse()
              .map((t) => (
                <span key={t.id} className="small muted">
                  {formatDate(t.createdAt)} · {t.type === "buy" ? "Bought" : "Sold"} {formatNumber(t.shares ?? 0)} {t.symbol}
                  {t.price ? ` @ ${formatCurrency(t.price)}` : ""}
                </span>
              ))}
          </div>
        ) : null}
        {run.reports.length ? <span className="small muted">{run.reports.length} weekly report card{run.reports.length === 1 ? "" : "s"} kept.</span> : null}
      </div>
    </details>
  );
}
