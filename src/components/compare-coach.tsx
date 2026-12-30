"use client";

// Compare Coach (Dec 29, 2026): on Trade, a stock next to 2–3 similar companies (Finnhub peers) with real
// numbers and their dates, which company shows the highest / lowest value on each metric, an AI
// explanation grounded only on those numbers, and a "Quiz me" mode. Educational comparison only.
import { CompareNews } from "./stock-news";
import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, GraduationCap, Plus, Scale, X } from "lucide-react";
import {
  askCompareCoach,
  COMPARE_DISCLAIMER,
  COMPARE_METRICS,
  leaderOf,
  makeQuiz,
  metricText,
  notComparable,
  pickCompareSet,
  quizReveal,
  quizStatsOf,
  rowAsOf,
  type QuizQuestion,
} from "@/lib/compare";
import { asOfLabel, DASH, fetchFundamentals, fetchPeers, type FundRow } from "@/lib/fundamentals";
import { universeEntry } from "@/lib/universe";
import { useApp } from "@/lib/store";
import { isValidSymbol, normalizeSymbol } from "@/lib/validation";
import { Panel } from "./ui";
import { SymbolSearch } from "./symbol-search";
import { shortName } from "@/lib/company-names";

const MAX = 4;

type Load = { status: "idle" | "loading" | "ok" | "error"; rows: FundRow[]; missing: string[]; note?: string };

export function CompareCoach({ symbol, autoFocus = false }: { symbol: string; autoFocus?: boolean }) {
  const { state, actions } = useApp();
  const base = normalizeSymbol(symbol);
  const etf = universeEntry(base)?.kind === "etf";
  const [set, setSet] = useState<string[]>([]);
  const [load, setLoad] = useState<Load>({ status: "idle", rows: [], missing: [] });
  const [adding, setAdding] = useState("");
  const [answer, setAnswer] = useState<{ text: string; ai: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState("");
  const [quiz, setQuiz] = useState<QuizQuestion | null>(null);
  const [reveal, setReveal] = useState<{ correct: boolean; text: string; picked: string } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const stats = quizStatsOf(state?.achievements);

  // A new stock: find its peers (debounced while typing), then load the numbers.
  useEffect(() => {
    if (!isValidSymbol(base) || etf) return;
    let alive = true;
    const t = window.setTimeout(async () => {
      setLoad({ status: "loading", rows: [], missing: [] });
      setAnswer(null);
      setQuiz(null);
      setReveal(null);
      const peers = await fetchPeers(base);
      if (!alive) return;
      const first = pickCompareSet(base, peers?.peers ?? [], 3);
      const got = await fetchFundamentals(first);
      if (!alive) return;
      let rows = got?.rows ?? [];
      // A peer without data is swapped for the next one Finnhub lists.
      const missing = first.filter((s) => !rows.some((r) => r.symbol === s));
      const spare = (peers?.more ?? []).filter((s) => !first.includes(s)).slice(0, Math.min(2, missing.filter((s) => s !== base).length));
      if (spare.length) {
        const extra = await fetchFundamentals(spare);
        if (!alive) return;
        rows = [...rows, ...(extra?.rows ?? [])].slice(0, 3);
      }
      setSet(rows.map((r) => r.symbol));
      setLoad({
        status: got ? "ok" : "error",
        rows,
        missing: missing.filter((s) => !rows.some((r) => r.symbol === s)),
        note: peers ? undefined : "Similar companies are unavailable right now; add tickers yourself below.",
      });
      if (autoFocus) panelRef.current?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }, 700);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [base, etf, autoFocus]);

  const rows = useMemo(() => set.map((s) => load.rows.find((r) => r.symbol === s)).filter((r): r is FundRow => !!r), [set, load.rows]);

  const changeSet = async (next: string[]) => {
    setAnswer(null);
    setQuiz(null);
    setReveal(null);
    const need = next.filter((s) => !load.rows.some((r) => r.symbol === s));
    if (!need.length) {
      setSet(next);
      return;
    }
    setLoad((l) => ({ ...l, status: "loading" }));
    const got = await fetchFundamentals(need);
    const added = got?.rows ?? [];
    setLoad((l) => ({ status: "ok", rows: [...l.rows.filter((r) => !added.some((a) => a.symbol === r.symbol)), ...added], missing: need.filter((s) => !added.some((a) => a.symbol === s)) }));
    setSet(next.filter((s) => s === base || added.some((a) => a.symbol === s) || load.rows.some((r) => r.symbol === s)));
  };

  const addTicker = (picked?: string) => {
    const s = normalizeSymbol(picked ?? adding);
    if (!isValidSymbol(s) || set.includes(s) || set.length >= MAX) return;
    setAdding("");
    void changeSet([...set, s]);
  };

  const explain = async () => {
    setAsking(true);
    setAskError("");
    const r = await askCompareCoach(rows.map((x) => x.symbol));
    setAsking(false);
    if (r.ok) setAnswer({ text: r.answer, ai: r.ai });
    else setAskError(r.error);
  };

  const startQuiz = () => {
    setReveal(null);
    setQuiz(makeQuiz(rows, Math.floor(Math.random() * 1000), quiz?.metric));
  };

  const pick = (s: string) => {
    if (!quiz || reveal) return;
    const r = quizReveal(rows, quiz, s);
    setReveal({ ...r, picked: s });
    actions.recordCompareQuiz(r.correct);
  };

  if (!isValidSymbol(base)) return null;

  return (
    <div ref={panelRef} id="compare-coach">
      <Panel className="stack gap-md" testId="compare-coach">
        <div className="row between wrap gap-sm">
          <strong className="row gap-sm">
            <Scale size={17} /> Compare {base} with similar companies
          </strong>
          <span className="small dim">{COMPARE_DISCLAIMER}</span>
        </div>

        {etf ? (
          <p className="small muted" style={{ margin: 0 }}>
            {base} is a fund that holds many companies, so a company-by-company comparison doesn’t apply. Try a single stock, like one of its holdings.
          </p>
        ) : load.status === "loading" && !rows.length ? (
          <p className="small muted" style={{ margin: 0 }} role="status">
            Loading company numbers…
          </p>
        ) : load.status === "error" && !rows.length ? (
          <p className="small muted" style={{ margin: 0 }}>
            Company data is unavailable right now. Nothing is shown rather than guessed.
          </p>
        ) : rows.length ? (
          <>
            <div className="table-wrap">
              <table className="cmp-table" data-testid="compare-table">
                <caption className="sr-only">
                  {`${rows.map((r) => r.symbol).join(", ")} side by side. Badges mark the highest value, or the lowest for P/E and debt.`}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    {rows.map((r) => (
                      <th scope="col" key={r.symbol}>
                        {r.symbol}
                        <span className="cmp-asof">{r.name ?? shortName(r.symbol) ?? ""}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {COMPARE_METRICS.map((m) => {
                    const lead = leaderOf(rows, m.key);
                    return (
                      <tr key={m.key}>
                        <th scope="row">{m.label}</th>
                        {rows.map((r) => (
                          <td key={r.symbol} data-metric={m.key} data-symbol={r.symbol}>
                            {notComparable(r, m.key) ? (
                              <span className="cmp-na" title={notComparable(r, m.key) ?? undefined} aria-label={`${DASH} ${notComparable(r, m.key)}`}>
                                {DASH}
                                <sup aria-hidden="true">*</sup>
                              </span>
                            ) : (
                              metricText(r, m.key)
                            )}
                            {lead === r.symbol ? <span className="cmp-lead">{m.leaderWord}</span> : null}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  <tr>
                    <th scope="row">Industry</th>
                    {rows.map((r) => (
                      <td key={r.symbol}>{r.industry ?? "—"}</td>
                    ))}
                  </tr>
                  <tr>
                    <th scope="row">Data as of</th>
                    {rows.map((r) => (
                      <td key={r.symbol} className="small dim" data-testid={`asof-${r.symbol}`}>
                        {rowAsOf(r, asOfLabel)}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="small dim" style={{ margin: 0 }}>
              “—” means the data source has no value (for P/E, also when profit is negative). Badges show the highest value, or the lowest for P/E and debt — a description, not a verdict.
              {naNotes(rows)}
              {load.missing.length ? ` No company data for: ${load.missing.join(", ")}.` : ""}
              {load.note ? ` ${load.note}` : ""}
            </p>

            <div className="cmp-chips" aria-label="Companies in this comparison">
              {rows.map((r) =>
                r.symbol === base ? (
                  <span key={r.symbol} className="pill">
                    {r.symbol}
                  </span>
                ) : (
                  <button key={r.symbol} type="button" className="pill" onClick={() => void changeSet(set.filter((s) => s !== r.symbol))} aria-label={`Remove ${r.symbol} from the comparison`}>
                    {r.symbol} <X size={12} />
                  </button>
                ),
              )}
              {set.length < MAX ? (
                <form
                  className="row gap-sm"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addTicker();
                  }}
                >
                  <label htmlFor="cmp-add" className="sr-only">
                    Add a ticker to compare
                  </label>
                  <SymbolSearch
                    id="cmp-add"
                    style={{ width: 190 }}
                    placeholder="Ticker or company"
                    value={adding}
                    onChange={setAdding}
                    onPick={(e) => addTicker(e.symbol)}
                  />
                  <button type="submit" className="btn btn-sm" disabled={!isValidSymbol(normalizeSymbol(adding))}>
                    <Plus size={14} /> Add
                  </button>
                </form>
              ) : null}
            </div>

            <CompareNews symbols={rows.map((r) => r.symbol)} />

            <details>
              <summary className="small">What these numbers mean</summary>
              <ul className="small muted" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
                {COMPARE_METRICS.map((m) => (
                  <li key={m.key}>
                    <strong>{m.label}:</strong> {m.meaning}
                  </li>
                ))}
              </ul>
            </details>

            <div className="row wrap gap-sm">
              <button type="button" className="btn btn-sm btn-primary" onClick={() => void explain()} disabled={asking || rows.length < 2}>
                <BookOpen size={15} /> {asking ? "Explaining…" : "Explain with the coach"}
              </button>
              <button type="button" className="btn btn-sm" onClick={startQuiz} disabled={rows.length < 2}>
                <GraduationCap size={15} /> {quiz ? "Next question" : "Quiz me"}
              </button>
              {stats.answered ? (
                <span className="small muted" data-testid="quiz-streak">
                  Quiz streak {stats.streak} · best {stats.best}
                </span>
              ) : null}
            </div>

            {askError ? (
              <p className="small loss" role="alert" style={{ margin: 0 }}>
                {askError}
              </p>
            ) : null}
            {answer ? (
              <div className="stack gap-sm" aria-live="polite" data-testid="compare-answer">
                <div className="cmp-answer small">{answer.text}</div>
                {!answer.ai ? <span className="small dim">Built-in explanation (the AI coach isn’t available right now).</span> : null}
              </div>
            ) : null}

            {quiz ? (
              <div className="stack gap-sm" data-testid="compare-quiz">
                <strong className="small">{quiz.prompt}</strong>
                <div className="cmp-quiz-options" role="group" aria-label="Your answer">
                  {quiz.options.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`btn btn-sm ${reveal?.picked === s ? "btn-primary" : ""}`}
                      onClick={() => pick(s)}
                      disabled={!!reveal}
                      aria-pressed={reveal?.picked === s}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                {reveal ? (
                  <p className={`small ${reveal.correct ? "gain" : ""}`} role="status" style={{ margin: 0 }}>
                    {reveal.text}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            No company numbers for {base}. Nothing is shown rather than guessed.
          </p>
        )}
      </Panel>
    </div>
  );
}

/** Footnote for hidden cells: "—* Not comparable for banks: …" (each reason once). */
function naNotes(rows: readonly FundRow[]): string {
  const reasons = new Set<string>();
  for (const r of rows) for (const m of COMPARE_METRICS) {
    const why = notComparable(r, m.key);
    if (why) reasons.add(why);
  }
  const parts: string[] = [];
  for (const why of reasons)
    parts.push(why === "Data looks off" ? `${DASH}* Data looks off: the source's value is implausible, so it isn't shown or compared.` : `${DASH}* ${why}: revenue, margin and debt mean something different for lenders and insurers.`);
  return parts.length ? ` ${parts.join(" ")}` : "";
}
