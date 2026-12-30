"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeftRight, ArrowRight, ArrowUpRight, Briefcase, History, Lightbulb, LineChart, MessageCircle, PieChart, RefreshCw } from "lucide-react";
import { formatCurrency, formatPercent, formatShareCount, formatSignedCurrency } from "@/lib/format";
import { realizedPnl, unpricedNote } from "@/lib/portfolio";
import { useAuth } from "@/lib/auth";
import { feedHealth } from "@/lib/live-quotes";
import { useApp } from "@/lib/store";
import { DisciplineCard } from "./discipline-card";
import { DailyCheckIn } from "./daily-check-in";
import { StarterBanner } from "./starter-banner";
import { TrimCard } from "./trim-card";
import { NewsCard } from "./news-card";
import { ChartSkeleton, EmptyState, Loading, Panel, PriceSkeleton, RowsSkeleton } from "./ui";
import { LIMITS } from "@/lib/validation";
import { SymBadge, SymName, useCompanyNames } from "./sym-name";

// The chart code loads after the page is interactive; a same-height shimmer holds its place.
const BenchmarkCard = dynamic(() => import("./benchmark-chart").then((m) => m.BenchmarkCard), {
  ssr: false,
  loading: () => (
    <div className="panel stack gap-sm">
      <ChartSkeleton height={176} />
    </div>
  ),
});

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}


export function DashboardHome() {
  const { ready, state, summary, market, refreshMarket, actions } = useApp();
  const { account } = useAuth();
  const [nameInput, setNameInput] = useState(account?.name?.trim() ?? "");
  const loaded = ready && state && summary;
  const firstName = loaded ? state.profileName.split(" ")[0] : "";
  // Backup, delayed or saved prices are labelled as such, never as a healthy live feed (F25).
  const health = feedHealth(market);
  // The header is drawn in the prerendered HTML too (before any script runs), so it only shows
  // what is the same for everyone until the workspace loads: the greeting depends on this
  // device's clock and the name on its saved profile, so both fill in once it has.
  const header = (
    <div className="row between wrap gap-md">
      <div className="stack gap-sm">
        <span className="eyebrow">{loaded ? greeting() : "\u00a0"}</span>
        <h1 style={{ fontSize: "2rem" }}>{firstName ? `Welcome back, ${firstName}` : "Your investing workspace"}</h1>
      </div>
      {loaded ? (
        <div className="row wrap gap-sm">
          <span className={`pill ${health.level === "error" || health.level === "backup" || health.level === "saved" ? "" : "pill-primary"}`} title={health.detail}>
            {health.label}
          </span>
          <button className="btn btn-sm" onClick={refreshMarket}>
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      ) : null}
    </div>
  );
  if (!loaded) {
    return (
      <div className="stack gap-lg animate-in">
        {header}
        <Loading header={false} />
      </div>
    );
  }

  const realized = realizedPnl(state);

  const saveName = (event: React.FormEvent) => {
    event.preventDefault();
    if (nameInput.trim()) actions.setProfileName(nameInput);
  };

  return (
    <div className="stack gap-lg animate-in">
      {header}

      {!firstName ? (
        <Panel className="row between wrap gap-md">
          <div className="stack" style={{ gap: 2 }}>
            <strong>Make it yours</strong>
            <span className="small muted">Add your name so Sentia can greet you.</span>
          </div>
          <form className="row gap-sm" onSubmit={saveName}>
            <input
              id="dashboard-name"
              name="name"
              className="input"
              style={{ maxWidth: 200 }}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Your name"
              maxLength={LIMITS.profileNameMax}
              aria-label="Your name"
            />
            <button className="btn btn-primary btn-sm" type="submit" disabled={!nameInput.trim()}>
              Save
            </button>
          </form>
        </Panel>
      ) : null}

      <StarterBanner />
      <TrimCard />

      <Panel strong className="panel-pad-lg hero-balance holo stack gap-md">
        <span className="eyebrow">Total portfolio value</span>
        <div className="row between wrap gap-md">
          <span className="value-xl">{market.status === "loading" && state.holdings.length ? <PriceSkeleton width="7em" /> : formatCurrency(summary.total)}</span>
          <span className={`badge ${summary.gain >= 0 ? "badge-gain" : "badge-loss"}`} title="Open-position P/L: current value vs. what you paid">
            {summary.gain >= 0 ? <ArrowUpRight size={16} /> : null}
            {formatSignedCurrency(summary.gain)} ({formatPercent(summary.gainPercent, true)}) open P/L
          </span>
        </div>
        {unpricedNote(summary) && market.status !== "loading" ? <span className="small muted">{unpricedNote(summary)}</span> : null}
        <div className="row wrap gap-md">
          <span className="pill">Cash {formatCurrency(summary.cash)}</span>
          <span className="pill">Invested {formatCurrency(summary.investments)}</span>
          <span className="pill">Realized P/L {formatSignedCurrency(realized)}</span>
          {state.holdings.length && market.quotes.length ? (
            <span className="pill" title={market.status === "open" ? "Change since the previous close" : "The last trading session's change (market closed)"}>
              {market.status === "open" ? "Today" : "Last session"}{" "}
              <span className={summary.dayChange >= 0 ? "gain" : "loss"}>
                {formatSignedCurrency(summary.dayChange)} ({formatPercent(summary.dayChangePercent, true)})
              </span>
            </span>
          ) : null}
        </div>
        <Link href="/app/portfolio" className="btn btn-primary" style={{ width: "fit-content" }}>
          View portfolio <ArrowRight size={16} />
        </Link>
      </Panel>

      <DailyCheckIn />

      <DisciplineCard compact />

      <div className="grid grid-2 fold-split">
        <HoldingsCard className="fold-pane-a" />
        <div className="fold-pane-b" style={{ minWidth: 0 }}>
          <BenchmarkCard />
        </div>
      </div>

      <NewsCard />

      <div className="grid grid-2">
        <QuickLink
          href="/app/trade"
          icon={<ArrowLeftRight size={18} />}
          title="Trade"
          body="Buy or sell against your cash balance."
        />
        <QuickLink
          href="/app/markets"
          icon={<LineChart size={18} />}
          title="Markets"
          body="Prices for your universe and holdings."
        />
        <QuickLink
          href="/app/allocate"
          icon={<PieChart size={18} />}
          title="Allocation"
          body="See how your capital is distributed."
        />
        <QuickLink
          href="/app/insights"
          icon={<Lightbulb size={18} />}
          title="Insights"
          body="Coaching tuned to your current portfolio."
        />
        <QuickLink
          href="/app/time-machine"
          icon={<History size={18} />}
          title="Time Machine"
          body="Replay the COVID crash, 2008 or 2021 with real prices."
        />
        <QuickLink
          href="/app/coach"
          icon={<MessageCircle size={18} />}
          title="Ask Sentia"
          body="Questions about your book, answered from your data."
        />
      </div>

      <Panel className="stack gap-sm">
        <RowLink
          href="/app/thesis"
          icon={<Lightbulb size={18} />}
          title="Investment theses"
          hint={`${state.theses.length} written`}
        />
      </Panel>

      <p className="disclaimer">
        Educational paper-trading only. Not investment advice. Your data stays private to you and is validated before every
        save.
      </p>
    </div>
  );
}

/** Top holdings at a glance (sits beside the benchmark chart; on a spanned foldable, one per pane). */
function HoldingsCard({ className }: { className?: string }) {
  const { summary, market } = useApp();
  const loading = market.status === "loading";
  const rows = summary ? [...summary.holdings].sort((a, b) => b.marketValue - a.marketValue).slice(0, 5) : [];
  const names = useCompanyNames(rows.map((r) => r.symbol));
  return (
    <Panel className={`stack gap-sm ${className ?? ""}`}>
      <div className="row between wrap gap-sm">
        <strong className="row gap-sm">
          <Briefcase size={17} /> Your holdings
        </strong>
        {rows.length ? (
          <Link href="/app/portfolio" className="btn btn-sm">
            See all
          </Link>
        ) : null}
      </div>
      {loading && rows.length ? (
        <RowsSkeleton rows={Math.min(3, rows.length)} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<ArrowLeftRight size={24} />}
          title="No trades yet"
          hint="Your first practice trade takes about a minute. It's all play money."
          action={{ label: "Make your first trade", href: "/app/trade" }}
        />
      ) : (
        <div className="list" data-names={names}>
          {rows.map((h) => (
            <Link key={h.symbol} href={`/app/trade?symbol=${encodeURIComponent(h.symbol)}`} className="list-row">
              <SymBadge symbol={h.symbol} />
              <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
                <strong>{h.symbol}</strong>
                <SymName symbol={h.symbol} detail={formatShareCount(h.shares)} />
              </div>
              <div className="stack" style={{ alignItems: "flex-end", gap: 2 }}>
                <strong>{formatCurrency(h.marketValue)}</strong>
                <span className="small" title="Day change · total gain vs. what you paid">
                  {h.hasQuote ? (
                    <>
                      <span className={h.dayChange >= 0 ? "gain" : "loss"}>{formatPercent(h.dayChangePercent, true)} day</span>
                      <span className="muted"> · </span>
                    </>
                  ) : null}
                  {h.hasQuote ? (
                    <span className={h.gain >= 0 ? "gain" : "loss"}>{formatPercent(h.gainPercent, true)} total</span>
                  ) : (
                    <span className="muted">Price unknown</span>
                  )}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </Panel>
  );
}

function QuickLink({ href, icon, title, body }: { href: string; icon: React.ReactNode; title: string; body: string }) {
  return (
    <Link href={href} className="panel holo stack gap-sm">
      <span className="trust-icon">{icon}</span>
      <strong>{title}</strong>
      <span className="small muted">{body}</span>
    </Link>
  );
}

function RowLink({ href, icon, title, hint }: { href: string; icon: React.ReactNode; title: string; hint: string }) {
  return (
    <Link href={href} className="row between" style={{ padding: "6px 0" }}>
      <span className="row gap-sm">
        <span className="trust-icon" style={{ width: 34, height: 34 }}>
          {icon}
        </span>
        <strong>{title}</strong>
      </span>
      <span className="row gap-sm muted small">
        {hint} <ArrowRight size={16} />
      </span>
    </Link>
  );
}
