"use client";

import { Newspaper } from "lucide-react";
import { newsCheckSummary } from "@/lib/news";
import { useApp } from "@/lib/store";
import { Panel } from "./ui";

/** Dec 29, 2026: Settings switch for the "Is this your plan, or the news?" prompt (on by default). */
export function NewsNudgeSettings() {
  const { state, actions } = useApp();
  if (!state) return null;
  const on = !state.achievements.newsNudgeOff;
  return (
    <Panel className="stack gap-md">
      <span className="row gap-sm">
        <Newspaper size={18} aria-hidden="true" /> <strong>News check before trades</strong>
      </span>
      <div className="switch-row">
        <span className="stack" style={{ gap: 2 }}>
          <span>Ask “Is this your plan, or the news?”</span>
          <span className="small muted">When you trade a stock within an hour of news about it, a quick question first. One tap carries on; it never blocks a trade.</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Ask before trades right after news"
          className="switch"
          onClick={() => actions.setNewsNudgeOff(on)}
          data-testid="news-nudge-switch"
        />
      </div>
    </Panel>
  );
}

/** Dec 29, 2026: Insights — "News-driven trades" (informational; from the prompt's answers, last 30 days). */
export function NewsDrivenPanel() {
  const { state } = useApp();
  if (!state) return null;
  const sum = newsCheckSummary(state.achievements.newsChecks);
  if (sum.total === 0) return null;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <Panel className="stack gap-sm" testId="news-driven">
      <span className="row gap-sm">
        <Newspaper size={18} aria-hidden="true" /> <strong>News-driven trades</strong>
        <span className="pill" style={{ marginLeft: "auto" }}>
          Last 30 days
        </span>
      </span>
      <p className="small muted" style={{ margin: 0 }}>
        {plural(sum.total, "trade")} came within an hour of news on {sum.symbols.slice(0, 4).join(", ")}
        {sum.symbols.length > 4 ? "…" : ""}. You said “It&apos;s my plan” {sum.plan === 1 ? "once" : `${sum.plan} times`} and paused to think {sum.think === 1 ? "once" : `${sum.think} times`}.
      </p>
      <p className="small dim" style={{ margin: 0 }}>
        Just for reflection: a plan written before the headline is the easiest way to tell the two apart.
      </p>
    </Panel>
  );
}
