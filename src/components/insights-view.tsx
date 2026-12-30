"use client";

import { NewsDrivenPanel } from "./news-settings";
import { useMemo } from "react";
import Link from "next/link";
import { ArrowLeftRight, CheckCircle2, Info, NotebookPen, TriangleAlert } from "lucide-react";
import { buildInsights, type InsightTone } from "@/lib/insights";
import { useApp } from "@/lib/store";
import { BiasRadarPanel, MoodPanel } from "./bias-mood";
import { DisciplineCard } from "./discipline-card";
import { TrimCard } from "./trim-card";
import { PageLoading, Panel, PageHeader } from "./ui";

const TONE_ICON: Record<InsightTone, React.ReactNode> = {
  good: <CheckCircle2 size={18} />,
  watch: <TriangleAlert size={18} />,
  info: <Info size={18} />,
};

const TONE_CLASS: Record<InsightTone, string> = {
  good: "pill-primary",
  watch: "pill-accent",
  info: "",
};

/** Same for everyone: part of the static HTML with the title (drawn before the workspace loads). */
const INSIGHTS_SUBTITLE = "Portfolio-aware coaching to keep your process on track.";

export function InsightsView() {
  const { ready, state, summary } = useApp();
  const insights = useMemo(() => (state && summary ? buildInsights(state, summary) : []), [state, summary]);

  if (!ready || !state || !summary) return <PageLoading title="Insights" subtitle={INSIGHTS_SUBTITLE} variant="insights" />;

  return (
    <div className="stack gap-lg animate-in">
      <PageHeader title="Insights" subtitle={INSIGHTS_SUBTITLE} />

      <TrimCard />
      <DisciplineCard />
      <BiasRadarPanel />
      <MoodPanel />
      <NewsDrivenPanel />

      <div className="grid grid-2">
        {insights.map((insight) => (
          <Panel key={insight.id} className="stack gap-sm">
            <span className={`pill ${TONE_CLASS[insight.tone]}`} style={{ width: "fit-content" }}>
              {TONE_ICON[insight.tone]} {insight.title}
            </span>
            <p className="muted small">{insight.body}</p>
          </Panel>
        ))}
      </div>

      <div className="grid grid-2">
        <Link href="/app/thesis" className="panel row gap-sm between">
          <span className="row gap-sm">
            <NotebookPen size={18} /> <strong>Write a thesis</strong>
          </span>
          <span className="small muted">Document why you hold each position</span>
        </Link>
        <Link href="/app/trade" className="panel row gap-sm between">
          <span className="row gap-sm">
            <ArrowLeftRight size={18} /> <strong>Rebalance</strong>
          </span>
          <span className="small muted">Buy or sell to act on these insights</span>
        </Link>
      </div>

      <p className="disclaimer">
        Educational coaching based on your simulated paper account. Not investment advice; bias flags are simple heuristics.
      </p>
    </div>
  );
}
