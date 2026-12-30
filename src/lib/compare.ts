// Compare Coach (Dec 29, 2026): side-by-side company numbers on Trade, which company shows the highest
// (or lowest) value on each metric, a "Quiz me" mode, and the AI explanation (POST /compare/coach).
// Educational comparison only: never a buy / sell verdict. Pure helpers are unit-tested.
import { apiConfigured, apiUrl } from "./api-config";
import { currentToken } from "./sentia-accounts";
import { DASH, pctOrDash, ratioOrDash, type FundRow } from "./fundamentals";

export const COMPARE_DISCLAIMER = "Educational comparison, not investment advice.";

export type MetricKey = "revenueGrowth" | "netMargin" | "pe" | "debtToEquity" | "return52w" | "analysts";

export type CompareMetric = {
  key: MetricKey;
  label: string;
  /** Plain-language meaning, shown under the table and in the quiz reveal. */
  meaning: string;
  /** Which end the "leader" badge names: the highest value, or the lowest. */
  high: boolean;
  /** The leader wording ("Highest" / "Lowest …"). */
  leaderWord: string;
};

export const COMPARE_METRICS: readonly CompareMetric[] = [
  { key: "revenueGrowth", label: "Revenue growth", meaning: "How much sales grew over the last 12 months compared with the 12 months before.", high: true, leaderWord: "Fastest growth" },
  { key: "netMargin", label: "Profit margin", meaning: "Cents of profit left from each $1 of sales after all costs (net margin, last 12 months).", high: true, leaderWord: "Highest margin" },
  { key: "pe", label: "P/E ratio", meaning: "Dollars the market pays for each $1 of yearly profit. Lower means less paid per $1 of profit — not automatically better or worse. Not shown when profit is negative.", high: false, leaderWord: "Lowest P/E" },
  { key: "debtToEquity", label: "Debt / equity", meaning: "Debt the company carries for each $1 of shareholder equity (latest quarter). Lower means less borrowing.", high: false, leaderWord: "Least debt" },
  { key: "return52w", label: "1-year return", meaning: "How much the share price moved over the past 52 weeks. Past performance, not a prediction.", high: true, leaderWord: "Biggest 1-year gain" },
  { key: "analysts", label: "Analyst consensus", meaning: "Share of Wall Street analysts with a positive rating (Finnhub's latest monthly count). Opinions, not facts.", high: true, leaderWord: "Most positive ratings" },
];

export function metricOf(key: MetricKey): CompareMetric {
  return COMPARE_METRICS.find((m) => m.key === key) as CompareMetric;
}

/** Share of analysts rating it positive (strong buy + buy), in percent with one decimal; null when none. */
export function positiveShare(row: Pick<FundRow, "rec">): number | null {
  const r = row.rec;
  if (!r || r.total <= 0) return null;
  return Math.round(((r.strongBuy + r.buy) / r.total) * 1000) / 10;
}

// ---- Sanity: numbers that don't compare (Dec 29, 2026 bug scan) ----------------------------------
// Compare showed JPM "revenue growth 108.98%": for banks and insurers, Finnhub's revenue, margin and
// debt figures mean something different (interest income, deposits, float), and some rows are simply
// off. Such cells show "—" with a reason, never lead a metric, never go into the quiz. The Worker applies
// the same rules before it builds the AI's data block (worker/src/compare-coach.ts), so the AI never sees them.

/** Finnhub industry labels whose revenue / margin / debt figures aren't comparable with other companies. */
export const FINANCIAL_INDUSTRIES: Readonly<Record<string, string>> = {
  Banking: "Not comparable for banks",
  "Financial Services": "Not comparable for banks",
  Insurance: "Not comparable for insurers",
};
/** Metrics that don't carry over to banks / insurers. */
export const FINANCIAL_METRICS: readonly MetricKey[] = ["revenueGrowth", "netMargin", "debtToEquity"];
export const DATA_LOOKS_OFF = "Data looks off";

/** Why a cell is hidden ("Not comparable for banks" / "Data looks off"), or null when it shows. */
export function notComparable(row: Pick<FundRow, "industry" | "revenueGrowth" | "netMargin">, key: MetricKey): string | null {
  const fin = row.industry ? FINANCIAL_INDUSTRIES[row.industry.trim()] : undefined;
  if (fin && FINANCIAL_METRICS.includes(key)) return fin;
  if (key === "revenueGrowth" && typeof row.revenueGrowth === "number" && Math.abs(row.revenueGrowth) > 100) return DATA_LOOKS_OFF;
  if (key === "netMargin" && typeof row.netMargin === "number" && (row.netMargin < -100 || row.netMargin > 100)) return DATA_LOOKS_OFF;
  return null;
}

export function metricValue(row: FundRow, key: MetricKey): number | null {
  if (notComparable(row, key)) return null;
  const v = key === "analysts" ? positiveShare(row) : row[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** The cell text: "17.9%", "24.14", "62 of 64 positive", or "—". */
export function metricText(row: FundRow, key: MetricKey): string {
  if (notComparable(row, key)) return DASH;
  switch (key) {
    case "revenueGrowth":
    case "netMargin":
      return pctOrDash(row[key]);
    case "return52w":
      return pctOrDash(row.return52w, true);
    case "pe":
      return ratioOrDash(row.pe, 1);
    case "debtToEquity":
      return ratioOrDash(row.debtToEquity, 2);
    case "analysts": {
      const r = row.rec;
      return r && r.total > 0 ? `${r.strongBuy + r.buy} of ${r.total} positive` : DASH;
    }
  }
}

/** Which symbol leads a metric (highest, or lowest for P/E and debt). null with < 2 values or a tie. */
export function leaderOf(rows: readonly FundRow[], key: MetricKey): string | null {
  const m = metricOf(key);
  const vals = rows.map((r) => ({ s: r.symbol, v: metricValue(r, key) })).filter((x): x is { s: string; v: number } => x.v !== null);
  if (vals.length < 2) return null;
  vals.sort((a, b) => (m.high ? b.v - a.v : a.v - b.v));
  const [first, second] = vals;
  if (!first || !second || first.v === second.v) return null;
  return first.s;
}

/** As-of line for a row: "Finnhub · Dec 29, 2026 · fundamentals through Sep 30, 2026". */
export function rowAsOf(row: FundRow, label: (d: string) => string): string {
  return `${row.source} · ${label(row.asOf)}${row.fiscalPeriod ? ` · results through ${label(row.fiscalPeriod)}` : ""}${row.rec ? ` · analysts ${label(row.rec.period)}` : ""}`;
}

/** Pick the companies to compare: the stock first, then up to `max - 1` peers that have data. */
export function pickCompareSet(base: string, peers: readonly string[], max = 3): string[] {
  const out = [base.toUpperCase()];
  for (const p of peers) {
    const s = p.toUpperCase();
    if (!out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

// ---- Quiz me ----------------------------------------------------------------------------------

export type QuizQuestion = { metric: MetricKey; prompt: string; options: string[]; answer: string };

/** A question about a metric with a clear leader; `seed` picks which (deterministic for tests). */
export function makeQuiz(rows: readonly FundRow[], seed: number, avoid?: MetricKey): QuizQuestion | null {
  const usable = COMPARE_METRICS.filter((m) => m.key !== avoid && leaderOf(rows, m.key) !== null);
  const pool = usable.length ? usable : COMPARE_METRICS.filter((m) => leaderOf(rows, m.key) !== null);
  if (!pool.length) return null;
  const m = pool[Math.abs(Math.floor(seed)) % pool.length] as CompareMetric;
  const answer = leaderOf(rows, m.key) as string;
  const which = m.high ? "the highest" : "the lowest";
  const prompt =
    m.key === "analysts"
      ? "Which company has the highest share of positive analyst ratings?"
      : m.key === "debtToEquity"
        ? "Which company carries the least debt for each $1 of equity?"
        : `Which company has ${which} ${m.label.toLowerCase()}?`;
  return { metric: m.key, prompt, options: rows.filter((r) => metricValue(r, m.key) !== null).map((r) => r.symbol), answer };
}

/** The reveal: right/wrong, the numbers, and what the metric means. */
export function quizReveal(rows: readonly FundRow[], q: QuizQuestion, picked: string): { correct: boolean; text: string } {
  const m = metricOf(q.metric);
  const values = rows.filter((r) => metricValue(r, q.metric) !== null).map((r) => `${r.symbol} ${metricText(r, q.metric)}`).join(", ");
  const correct = picked === q.answer;
  return { correct, text: `${correct ? "Right" : `Not quite — it's ${q.answer}`}. ${values}. ${m.meaning}` };
}

export { EMPTY_QUIZ, nextQuizStats, quizStatsOf, type QuizStats } from "./quiz-stats";

// ---- AI explanation ---------------------------------------------------------------------------

export type CompareCoachAnswer =
  | { ok: true; answer: string; ai: boolean; used?: number; limit?: number }
  | { ok: false; error: string; limitReached?: boolean };

export async function askCompareCoach(symbols: string[], token: string | null | undefined = undefined, f: typeof fetch = fetch): Promise<CompareCoachAnswer> {
  if (token === undefined) token = currentToken();
  if (!apiConfigured()) return { ok: false, error: "The coach needs the Sentia service, which isn't reachable right now." };
  try {
    const res = await f(apiUrl("/compare/coach"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ symbols }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => ({}))) as { answer?: string; ai?: boolean; error?: string; limitReached?: boolean; used?: number; limit?: number };
    if (!res.ok || typeof body.answer !== "string") return { ok: false, error: body.error ?? "The coach couldn't answer right now.", limitReached: body.limitReached };
    const answer = body.answer.includes(COMPARE_DISCLAIMER) ? body.answer : `${body.answer}\n\n${COMPARE_DISCLAIMER}`;
    return { ok: true, answer, ai: body.ai === true, used: body.used, limit: body.limit };
  } catch {
    return { ok: false, error: "The coach couldn't answer right now." };
  }
}
