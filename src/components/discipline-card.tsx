"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, ShieldCheck, Target } from "lucide-react";
import {
  DISCIPLINE_NAME,
  DISCIPLINE_RULES,
  disciplineChangeWhy,
  disciplineColor,
  disciplineScore,
  disciplineSnapshot,
  milestoneFor,
  partsSum,
  reconcileParts,
  weakestPart,
  type DisciplineScore,
  type DisciplineSnapshot,
  type StockRow,
} from "@/lib/discipline";
import { scoreDayFrom, scoreDaysOf, shouldSaveScoreDay, sparkPoints, todayLine } from "@/lib/discipline-days";
import { goalLine, parseScoreGoal, SCORE_GOAL_DEFAULT, SCORE_GOAL_MAX, SCORE_GOAL_MIN, scoreGoalOf } from "@/lib/score-goal";
import { marketToday } from "@/lib/check-in";
import { formatPercent } from "@/lib/format";
import { celebrateNow, useApp } from "@/lib/store";
import { Panel } from "./ui";
import { recordDisciplineForSession } from "@/lib/weekly-recap";

/** Discipline Score for the current account (null until the store is ready). */
export function useDiscipline(): DisciplineScore | null {
  const { state, summary } = useApp();
  const result = useMemo(() => {
    if (!state || !summary) return null;
    // eslint-disable-next-line react-hooks/purity -- the 30-day bias window is relative to "now" by design
    return disciplineScore(state, summary, Date.now());
  }, [state, summary]);
  // Keep one score per day for the signed-in account (used by the opt-in weekly recap email).
  const score = result?.score ?? null;
  useEffect(() => {
    if (score !== null) recordDisciplineForSession(score);
  }, [score]);
  return result;
}

const scoreColor = disciplineColor;

const WHY_KEY = "sentia.disciplineWhy.v1";
type StoredWhy = { n: number; snap: DisciplineSnapshot; why: string | null };

function readWhy(): StoredWhy | null {
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem(WHY_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredWhy;
    return typeof v?.n === "number" && v.snap && typeof v.snap.score === "number" ? v : null;
  } catch {
    return null;
  }
}

/**
 * "Why it changed" after a trade: compares the score with the one recorded at the
 * previous trade count. Waits for quotes so a half-loaded portfolio never explains a fake move.
 */
function useDisciplineWhy(result: DisciplineScore | null): string | null {
  const { state, market } = useApp();
  const hasQuotes = market.quotes.length > 0;
  const n = state ? state.transactions.filter((t) => t.type === "buy" || t.type === "sell").length : 0;
  const why = useMemo(() => {
    if (!result || !hasQuotes) return null;
    const stored = readWhy();
    if (!stored) return null;
    if (stored.n === n) return stored.why;
    return stored.n < n ? disciplineChangeWhy(stored.snap, result) : null;
  }, [result, hasQuotes, n]);
  useEffect(() => {
    if (!result || !hasQuotes) return;
    const stored = readWhy();
    if (stored && stored.n === n) return;
    try {
      window.localStorage.setItem(WHY_KEY, JSON.stringify({ n, snap: disciplineSnapshot(result), why } satisfies StoredWhy));
    } catch {
      // storage full or blocked; the line is optional
    }
  }, [result, hasQuotes, n, why]);
  return why;
}

export function Gauge({ score, size = 132, label = "Discipline" }: { score: number; size?: number; label?: string }) {
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - Math.max(0, Math.min(100, score)) / 100);
  return (
    <div className="gauge" style={{ width: size, height: size }} role="img" aria-label={`${label} score ${score} out of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="gauge-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />
        <circle
          className="gauge-value"
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          stroke={scoreColor(score)}
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ filter: `drop-shadow(0 0 8px ${scoreColor(score)}66)` }}
        />
      </svg>
      <div className="gauge-label">
        <span className="gauge-score">{score}</span>
        <span className="small dim">/ 100</span>
      </div>
    </div>
  );
}

function Parts({ result }: { result: DisciplineScore }) {
  return (
    <div className="discipline-parts">
      {result.parts.map((p) => (
        <div key={p.key} className="stack" style={{ gap: 4 }}>
          <div className="row between small">
            <strong>{p.label}</strong>
            <span className="muted">
              {Math.round(p.points)}/{p.max}
            </span>
          </div>
          <div className="part-bar" aria-hidden="true">
            <span style={{ width: `${(p.points / p.max) * 100}%` }} />
          </div>
          <span className="small dim">{p.detail}</span>
        </div>
      ))}
    </div>
  );
}

const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
const yes = (ok: boolean, label: string) => (
  <span className={`disc-flag ${ok ? "ok" : "no"}`}>
    <span aria-hidden="true">{ok ? "✓" : "✗"}</span> {label}
    <span className="sr-only">{ok ? " yes" : " no"}</span>
  </span>
);

function StockRowItem({ row }: { row: StockRow }) {
  const sym = encodeURIComponent(row.symbol);
  return (
    <li className="disc-row" data-testid="disc-row" data-symbol={row.symbol}>
      <div className="row between gap-sm">
        <strong>
          {row.symbol} <span className="small muted">{formatPercent(row.weightPct, false, row.weightPct < 10 ? 1 : 0)}</span>
        </strong>
        <span className={`small ${row.lostTotal > 0 ? "loss" : "gain"}`} data-testid="disc-row-lost">
          {row.lostTotal > 0 ? `−${fmt1(row.lostTotal)} pts` : "no points lost"}
        </span>
      </div>
      <div className="disc-flags small">
        {yes(row.thesis, "Thesis")}
        {yes(row.guarded, "Alert/stop")}
        {yes(row.sizeOk, `Size ≤ ${DISCIPLINE_RULES.maxPositionPct}%`)}
        <span className={`disc-flag ${row.biasFlags ? "no" : "ok"}`}>
          {row.biasFlags} bias flag{row.biasFlags === 1 ? "" : "s"}
        </span>
      </div>
      {row.lostTotal > 0 ? (
        <span className="small dim">
          {[
            row.lost.thesis ? `Thesis −${fmt1(row.lost.thesis)}` : "",
            row.lost.riskTools ? `Alerts & stops −${fmt1(row.lost.riskTools)}` : "",
            row.lost.sizing ? `Sizing −${fmt1(row.lost.sizing)}` : "",
            row.lost.biases ? `Biases −${fmt1(row.lost.biases)}` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
          {row.hasQuote ? "" : " · no live price, valued at cost"}
        </span>
      ) : null}
      {!row.thesis || !row.guarded ? (
        <div className="row wrap gap-sm small">
          {!row.thesis ? (
            <Link className="text-link" href={`/app/thesis?symbol=${sym}`}>
              Write thesis
            </Link>
          ) : null}
          {!row.guarded ? (
            <>
              <Link className="text-link" href={`/app/watchlist?alert=${sym}`}>
                Set alert
              </Link>
              <Link className="text-link" href={`/app/trade?side=sell&symbol=${sym}`}>
                Set stop
              </Link>
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function ByStock({ result }: { result: DisciplineScore }) {
  const rec = reconcileParts(result);
  const sum = partsSum(result);
  return (
    <div className="stack gap-sm grow disc-bystock" data-testid="disc-bystock">
      {result.rows.length ? (
        <ul className="disc-rows">
          {result.rows.map((r) => (
            <StockRowItem key={r.symbol} row={r} />
          ))}
        </ul>
      ) : (
        <span className="small muted">No holdings yet. Every stock you buy gets a row here.</span>
      )}
      {result.account.diversification > 0 || result.account.biases > 0 ? (
        <div className="disc-row" data-testid="disc-account">
          <div className="row between gap-sm">
            <strong>Whole portfolio</strong>
            <span className="small loss">−{fmt1(result.account.diversification + result.account.biases)} pts</span>
          </div>
          <span className="small dim">
            {[
              result.account.diversification ? `Diversification −${fmt1(result.account.diversification)} (scored on your mix as a whole)` : "",
              result.account.biases ? `Biases −${fmt1(result.account.biases)} (flags on tickers you no longer hold, or on no single ticker)` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      ) : null}
      <details className="small disc-math">
        <summary>How it adds up</summary>
        <ul className="stack" style={{ gap: 4, margin: "8px 0 0", paddingLeft: 18 }} data-testid="disc-math">
          {rec.map((p) => (
            <li key={p.key}>
              {p.label}: {p.max}
              {p.stockLost ? ` − ${fmt1(p.stockLost)} (stocks)` : ""}
              {p.accountLost ? ` − ${fmt1(p.accountLost)} (whole portfolio)` : ""} = <strong>{fmt1(p.points)}</strong>
            </li>
          ))}
          <li>
            Total {fmt1(sum)}, rounded to <strong>{result.score}</strong>. Points are rounded to 0.1 per stock so each part adds up exactly.
          </li>
        </ul>
      </details>
    </div>
  );
}

/** 30-day score line (saved market-day scores plus today's live score). */
function ScoreSpark({ points }: { points: { d: string; s: number }[] }) {
  if (points.length < 2) return null;
  const w = 120;
  const h = 28;
  const min = Math.min(...points.map((p) => p.s));
  const max = Math.max(...points.map((p) => p.s));
  const span = Math.max(max - min, 4);
  const lo = min - (span - (max - min)) / 2;
  const xy = points.map((p, i) => `${((i / (points.length - 1)) * w).toFixed(1)},${(h - 2 - ((p.s - lo) / span) * (h - 4)).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  return (
    <span className="row gap-sm small dim disc-spark" data-testid="disc-spark">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Discipline Score over the last ${points.length} market days: from ${points[0]?.s} to ${last?.s}`}>
        <polyline points={xy} fill="none" stroke={disciplineColor(last?.s ?? 0)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      {points.length} days
    </span>
  );
}

/** "Today: 60 → 57 · NVDA rose to 26% of your portfolio, above the 20% sizing guide." */
function useTodayLine(result: DisciplineScore | null) {
  const { state, market } = useApp();
  const hasQuotes = market.quotes.length > 0;
  return useMemo(() => {
    if (!result || !state || !hasQuotes) return { line: null, spark: [] as { d: string; s: number }[] };
    // eslint-disable-next-line react-hooks/purity -- "today" is relative to now by design
    const today = marketToday(Date.now());
    const days = scoreDaysOf(state);
    return { line: todayLine(days, today, result), spark: sparkPoints(days, today, result.score) };
  }, [result, state, hasQuotes]);
}

/**
 * Dec 29, 2026: score goal. "Goal 80 · 3 market days in a row at or above" with Edit, or a
 * "Set a score goal" link when none is set (no goal = off).
 */
function ScoreGoalRow({ live }: { live: number }) {
  const { state, market, actions } = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const goal = state ? scoreGoalOf(state) : null;
  const hasQuotes = market.quotes.length > 0;
  const line = useMemo(() => {
    if (!state || goal === null) return null;
    // eslint-disable-next-line react-hooks/purity -- "today" is relative to now by design
    return goalLine(scoreDaysOf(state), marketToday(Date.now()), hasQuotes ? live : null, goal);
  }, [state, goal, live, hasQuotes]);
  if (!state) return null;
  const open = () => {
    setDraft(String(goal ?? SCORE_GOAL_DEFAULT));
    setError("");
    setEditing(true);
  };
  if (editing) {
    return (
      <form
        className="row wrap gap-sm small disc-goal-form"
        data-testid="disc-goal-form"
        onSubmit={(e) => {
          e.preventDefault();
          const r = parseScoreGoal(draft);
          if ("error" in r) {
            setError(r.error);
            return;
          }
          try {
            actions.setScoreGoal(r.goal);
            setEditing(false);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Couldn't save the goal.");
          }
        }}
      >
        <label htmlFor="disc-goal-input" className="row gap-sm" style={{ alignItems: "center" }}>
          <Target size={15} aria-hidden="true" /> Score goal
        </label>
        <input
          id="disc-goal-input"
          className="input"
          style={{ width: 76 }}
          inputMode="numeric"
          min={SCORE_GOAL_MIN}
          max={SCORE_GOAL_MAX}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-describedby="disc-goal-help"
          data-testid="disc-goal-input"
        />
        <button type="submit" className="btn btn-sm btn-primary" data-testid="disc-goal-save">
          Save
        </button>
        {goal !== null ? (
          <button
            type="button"
            className="btn btn-sm"
            data-testid="disc-goal-off"
            onClick={() => {
              actions.setScoreGoal(null);
              setEditing(false);
            }}
          >
            Turn off
          </button>
        ) : null}
        <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
          Cancel
        </button>
        <span id="disc-goal-help" className="dim" style={{ flexBasis: "100%" }}>
          {SCORE_GOAL_MIN}–{SCORE_GOAL_MAX}. Counts market days in a row at or above it; weekends and holidays don&apos;t break it.
        </span>
        {error ? (
          <span className="form-error" role="alert" style={{ flexBasis: "100%" }}>
            {error}
          </span>
        ) : null}
      </form>
    );
  }
  if (goal === null || !line) {
    return (
      <button type="button" className="text-link link-button small disc-goal-set" style={{ width: "fit-content" }} onClick={open} data-testid="disc-goal-set">
        <Target size={14} aria-hidden="true" /> Set a score goal
      </button>
    );
  }
  return (
    <span className="row wrap gap-sm small" style={{ alignItems: "center" }} data-testid="disc-goal" data-goal={goal} data-streak={line.streak}>
      <Target size={15} aria-hidden="true" />
      <strong>Goal {goal}</strong>
      <span className={line.streak > 0 || line.atGoal ? "gain" : "muted"}>· {line.text}</span>
      <button type="button" className="text-link link-button" onClick={open} data-testid="disc-goal-edit">
        Edit
      </button>
    </span>
  );
}

/** Prominent Discipline Score card. `compact` (Home) links to the full breakdown on Insights. */
export function DisciplineCard({ compact }: { compact?: boolean }) {
  const result = useDiscipline();
  const why = useDisciplineWhy(result);
  const { line, spark } = useTodayLine(result);
  const [view, setView] = useState<"parts" | "stock">("parts");
  useEffect(() => {
    // Home's "By stock" link lands here with #by-stock.
    if (compact || typeof window === "undefined" || window.location.hash !== "#by-stock") return;
    const t = window.setTimeout(() => {
      setView("stock");
      document.getElementById("by-stock")?.scrollIntoView({ block: "start" });
    }, 0);
    return () => window.clearTimeout(t);
  }, [compact]);
  if (!result) return null;
  const weak = weakestPart(result);
  const gauge = <Gauge score={result.score} />;
  return (
    <div id={compact ? undefined : "by-stock"} className="disc-anchor">
    <Panel strong className="holo stack gap-md">
      <div className="row between wrap gap-sm">
        <strong className="row gap-sm">
          <ShieldCheck size={18} /> {DISCIPLINE_NAME}
        </strong>
        <span className="pill pill-primary">{result.grade}</span>
      </div>
      {line ? (
        <span className="small" role="status" data-testid="disc-today">
          <strong>
            {line.label}: {line.from} → {line.to}
          </strong>
          {line.reason ? <span className="muted"> · {line.reason}</span> : null}
        </span>
      ) : null}
      {why ? (
        <span className="small muted" role="status">
          {why}
        </span>
      ) : null}
      <ScoreSpark points={spark} />
      <ScoreGoalRow live={result.score} />
      {!compact ? (
        <div className="segmented segmented-sm" role="group" aria-label="Breakdown view">
          {(["parts", "stock"] as const).map((v) => (
            <button key={v} type="button" className={view === v ? "active" : ""} aria-pressed={view === v} data-testid={`disc-view-${v}`} onClick={() => setView(v)}>
              {v === "parts" ? "By part" : "By stock"}
            </button>
          ))}
        </div>
      ) : null}
      <div className="row wrap gap-lg" style={{ alignItems: "center" }}>
        {compact ? (
          <Link href="/app/insights#by-stock" className="gauge-link" aria-label={`${DISCIPLINE_NAME} ${result.score}: see it by stock`} data-testid="disc-gauge-link">
            {gauge}
          </Link>
        ) : (
          <button
            type="button"
            className="gauge-link"
            onClick={() => setView((v) => (v === "parts" ? "stock" : "parts"))}
            aria-label={view === "parts" ? "Show the score by stock" : "Show the score by part"}
            data-testid="disc-gauge-toggle"
          >
            {gauge}
          </button>
        )}
        {compact ? (
          <div className="stack gap-sm grow" style={{ minWidth: 220 }}>
            <span className="muted">
              A process score, not a profit score: theses, sizing, diversification, biases avoided and risk tools. It moves with the market when position sizes change.
            </span>
            {weak ? (
              <span className="small">
                <strong>Next best step:</strong> {weak.tip}
              </span>
            ) : (
              <span className="small gain">Every part is at or near full marks. Keep it up.</span>
            )}
            <div className="row wrap gap-sm">
              <Link href="/app/insights" className="btn btn-sm" style={{ width: "fit-content" }}>
                See breakdown <ArrowRight size={15} />
              </Link>
              <Link href="/app/insights#by-stock" className="btn btn-sm" style={{ width: "fit-content" }}>
                By stock
              </Link>
            </div>
          </div>
        ) : view === "stock" ? (
          <ByStock result={result} />
        ) : (
          <Parts result={result} />
        )}
      </div>
      {!compact && weak && view === "parts" ? (
        <span className="small muted">
          <strong>Most room to grow:</strong> {weak.label}. {weak.tip}
        </span>
      ) : null}
    </Panel>
    </div>
  );
}

/**
 * Celebrates crossing a Discipline Score milestone (60 / 75 / 90). The first run
 * only records a baseline, so opening the app never fires a celebration by itself.
 * Waits for live quotes so a half-loaded portfolio can't trigger it.
 */
export function DisciplineWatcher() {
  const { state, market, actions } = useApp();
  const result = useDiscipline();
  const hasQuotes = market.quotes.length > 0;
  const stored = state?.achievements.disciplineMilestone;
  const score = result?.score ?? null;
  useEffect(() => {
    if (!hasQuotes || score === null || stored === undefined) return;
    const reached = milestoneFor(score);
    try {
      if (stored === null) {
        actions.recordDisciplineMilestone(reached);
      } else if (reached > stored) {
        actions.recordDisciplineMilestone(reached);
        celebrateNow("Discipline milestone", `Your Discipline Score reached ${reached}+. Process over luck.`);
      }
    } catch {
      // Store not ready; try on the next change.
    }
  }, [hasQuotes, score, stored, actions]);
  // Dec 29, 2026: one snapshot per market day (the first at once, a changed score at most every 30 min).
  useEffect(() => {
    if (!hasQuotes || !result || !state) return;
    const now = Date.now();
    const day = scoreDayFrom(result, marketToday(now));
    if (!shouldSaveScoreDay(scoreDaysOf(state), day, lastScoreDaySave, now)) return;
    try {
      actions.recordScoreDay(day);
      lastScoreDaySave = now;
    } catch {
      // Store not ready; try on the next change.
    }
  }, [hasQuotes, result, state, actions]);
  return null;
}

/** When this tab last saved a score snapshot (throttles re-saves on price refreshes). */
let lastScoreDaySave = 0;
