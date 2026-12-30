import { nextQuizStats, quizStatsOf } from "./quiz-stats";
import { withNewsCheck, type NewsCheck } from "./news";
import { nameForSymbol } from "./market";
import { checkInsOf, withCheckIn } from "./check-in";
import { scoreDaysOf, withScoreDay, type ScoreDay } from "./discipline-days";
import { isScoreGoal, SCORE_GOAL_MAX, SCORE_GOAL_MIN } from "./score-goal";
import { computeBuy, computeSell, round2, TradeError } from "./portfolio";
import {
  AppState,
  AppStateSchema,
  DEFAULT_PROFILE,
  DEFAULT_SETTINGS,
  NEW_ACCOUNT_SETTINGS,
  EXPERIENCE_LEVELS,
  FOCUS_AREAS,
  PRACTICE_GOALS,
  SCHEMA_VERSION,
  Thesis,
  Transaction,
  type LedgerHistory,
  type Mood,
  type Settings,
  type TradePlan,
  type WeeklyReport,
} from "./types";
import { isTradableSymbol, LIMITS } from "./validation";
import { cleanPicks } from "./multi-pick";
import { emptyHistory, rollActivity } from "./ledger";
import { DEFAULT_ACCOUNT_SIZE, starterPositions, type StarterPrices, type StarterSymbol } from "./account-size";

export const STORAGE_KEY = "sentia.state.v2";
// Older keys read as a fallback so data from before the rebrand isn't lost.
export const LEGACY_STORAGE_KEYS = ["trellis.state.v2", "ainvestpro.state.v2"];
/** Where unreadable saved data is copied before a fresh workspace replaces it. */
export const UNREADABLE_BACKUP_KEY = "sentia.state.unreadable-backup";

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  // Older mobile WebKit (iOS Safari < 15.4) lacks crypto.randomUUID.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // version 4 (bytes has 16 entries)
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex
    .slice(8, 10)
    .join("")}-${hex.slice(10, 16).join("")}`;
}

/**
 * A new practice account of `size` dollars in total (Dec 25, 2026: the user picks it; default
 * $50,000). With `starter` (default) about 35% of it starts in three sample funds bought as whole
 * shares (VTI 20%, VXUS 8%, BND 7%, rounded down; at `prices` when given, e.g. the device's last real
 * quotes, else fixed prices) and the rest is cash; a size too small for whole shares of all three
 * starts as cash only.
 * The opening deposit is exactly `size`, so cash + positions at cost always equal the chosen size.
 */
export function createInitialState(size: number = DEFAULT_ACCOUNT_SIZE, options: { starter?: boolean; prices?: StarterPrices } = {}): AppState {
  const created = nowIso();
  const total = Number.isFinite(size) && size > 0 ? Math.min(Math.round(size), LIMITS.maxMoney) : DEFAULT_ACCOUNT_SIZE;
  const seedHoldings = options.starter === false ? [] : starterPositions(total, options.prices);
  // A starter thesis for each seeded holding so the demo shows the linkage
  // (and the "thesis coverage" insight) working out of the box.
  const seedTheses: Record<StarterSymbol, Pick<Thesis, "title" | "rationale" | "risks" | "conviction">> = {
    VTI: {
      title: "Own the entire US market",
      rationale:
        "A single low-cost fund that holds essentially every US public company. Broad diversification plus long-run earnings growth make it a durable core holding I can keep adding to through any cycle.",
      risks: "Market-wide drawdowns and stretches of weak US growth; it offers no shelter when the whole market falls.",
      conviction: 5,
    },
    VXUS: {
      title: "Diversify beyond the US",
      rationale:
        "Exposure to developed and emerging markets outside the US. It broadens the book and taps growth and valuations that don't move one-for-one with domestic stocks.",
      risks: "Currency swings, geopolitical risk, and periods where international equities lag the US.",
      conviction: 4,
    },
    BND: {
      title: "Ballast for the portfolio",
      rationale:
        "A broad US investment-grade bond fund held for stability and income. It dampens overall volatility and provides dry powder to rebalance into stocks when they fall.",
      risks: "Rising interest rates pressure bond prices, and real returns can be thin when inflation runs hot.",
      conviction: 3,
    },
  };

  const initialDeposit = total;

  const transactions: Transaction[] = [
    {
      id: newId(),
      type: "deposit",
      amount: initialDeposit,
      cashAfter: initialDeposit,
      note: "Starting balance",
      createdAt: created,
    },
  ];

  // Build theses first so each holding can link to the appropriate one.
  const thesisIdBySymbol: Record<string, string> = {};
  const theses: Thesis[] = seedHoldings.map((h) => {
    const seed = seedTheses[h.symbol];
    const id = newId();
    thesisIdBySymbol[h.symbol] = id;
    return {
      id,
      symbol: h.symbol,
      title: seed.title,
      rationale: seed.rationale,
      risks: seed.risks,
      conviction: seed.conviction,
      createdAt: created,
      updatedAt: created,
    };
  });

  let runningCash = initialDeposit;
  const holdings = seedHoldings.map((h) => {
    const cost = round2(h.shares * h.avgCost);
    runningCash = round2(runningCash - cost);
    transactions.push({
      id: newId(),
      type: "buy",
      symbol: h.symbol,
      shares: h.shares,
      price: h.avgCost,
      amount: cost,
      cashAfter: runningCash,
      note: "Opening position",
      createdAt: created,
    });
    return {
      id: newId(),
      symbol: h.symbol,
      name: nameForSymbol(h.symbol),
      shares: h.shares,
      avgCost: h.avgCost,
      thesisId: thesisIdBySymbol[h.symbol],
      createdAt: created,
      updatedAt: created,
    };
  });

  return {
    version: SCHEMA_VERSION,
    profileName: "",
    onboardedAt: null,
    profileSetupAt: null,
    profile: { ...DEFAULT_PROFILE },
    cash: runningCash,
    holdings,
    theses,
    transactions,
    history: emptyHistory() as LedgerHistory,
    watchlist: [],
    alerts: [],
    orders: [],
    snapshots: [],
    settings: { ...NEW_ACCOUNT_SETTINGS },
    achievements: { disciplineMilestone: null },
    replay: null,
    replayHistory: [],
    leagues: [],
    reports: [],
    badges: [],
    dips: [],
    startingSize: total,
    pastRuns: [],
    createdAt: created,
    updatedAt: created,
  };
}

/**
 * Stamp updatedAt after every mutation. This is also the one place the activity list is kept to
 * its 1,000 entries: older ones roll into `history` (lifetime P/L, net cash moves, and their plans
 * and reviews for the journal) instead of disappearing (ledger.ts rollActivity).
 */
export function commit(state: AppState): AppState {
  const rolled = rollActivity(state.transactions, state.history ?? emptyHistory(), LIMITS.maxTransactions, LIMITS.maxJournal);
  return { ...state, transactions: rolled.transactions, history: rolled.history as LedgerHistory, updatedAt: nowIso() };
}

/** Append an activity entry (commit() rolls the oldest off past 1,000, into `history`). */
export function pushTransaction(transactions: Transaction[], tx: Transaction): Transaction[] {
  return [...transactions, tx];
}

// ---- Cash ----------------------------------------------------------------

export function deposit(state: AppState, amount: number, note = ""): AppState {
  const value = round2(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error("Deposit must be a positive amount.");
  const cash = round2(state.cash + value);
  if (cash > LIMITS.maxMoney) throw new Error("That deposit would exceed the maximum balance.");
  const tx: Transaction = {
    id: newId(),
    type: "deposit",
    amount: value,
    cashAfter: cash,
    note,
    createdAt: nowIso(),
  };
  return commit({ ...state, cash, transactions: pushTransaction(state.transactions, tx) });
}

export function withdraw(state: AppState, amount: number, note = ""): AppState {
  const value = round2(amount);
  if (value <= 0) throw new Error("Withdrawal must be a positive amount.");
  if (value > state.cash + 1e-9) throw new Error("Not enough cash to withdraw that amount.");
  const cash = round2(state.cash - value);
  const tx: Transaction = {
    id: newId(),
    type: "withdraw",
    amount: value,
    cashAfter: cash,
    note,
    createdAt: nowIso(),
  };
  return commit({ ...state, cash, transactions: pushTransaction(state.transactions, tx) });
}

// ---- Trading -------------------------------------------------------------

/** Optional context recorded on a trade: the user's mood and the symbol's day change (v4), pre-trade plan (v5, buys). */
/**
 * `costs` (v8, realistic mode): commission and market-order slippage for this trade (see realistic.ts);
 * the price passed in is the quote, and the trade records the worse fill. `orderId` (v8): the limit/stop
 * order this trade fills, stored on the trade so the two stay exactly linked.
 */
export type TradeMeta = { mood?: Mood; dayChange?: number; plan?: TradePlan; costs?: { fee: number; slippagePct: number } | null; orderId?: string };

/** The fill price and the extra fields realistic-mode costs and an order link add to a trade. */
function costFields(side: "buy" | "sell", price: number, meta: TradeMeta | undefined): { price: number; fee?: number; extra: Pick<Transaction, "fee" | "slippagePct" | "orderId"> } {
  const extra: Pick<Transaction, "fee" | "slippagePct" | "orderId"> = {};
  if (meta?.orderId) extra.orderId = meta.orderId;
  const c = meta?.costs;
  if (!c) return { price, extra };
  const slip = Number.isFinite(c.slippagePct) && c.slippagePct > 0 ? Math.min(LIMITS.slippageMaxPct, c.slippagePct) : 0;
  const fee = Number.isFinite(c.fee) && c.fee > 0 ? round2(Math.min(LIMITS.commissionMax, c.fee)) : 0;
  const filled = slip ? round2(side === "buy" ? price * (1 + slip / 100) : price * (1 - slip / 100)) : price;
  if (slip) extra.slippagePct = slip;
  if (fee) extra.fee = fee;
  return { price: filled > 0 ? filled : price, ...(fee ? { fee } : {}), extra };
}

/** Trim and bound pre-trade checklist answers; null when they're incomplete. */
export function cleanPlan(plan: TradePlan | undefined): TradePlan | null {
  if (!plan) return null;
  const why = plan.why.trim().slice(0, 300);
  const exit = plan.exit.trim().slice(0, 300);
  const risk = round2(plan.risk);
  if (!why || !exit || !Number.isFinite(risk) || risk < 0) return null;
  return { why, exit, risk: Math.min(risk, LIMITS.maxMoney) };
}

function metaFields(meta: TradeMeta | undefined): Pick<Transaction, "mood" | "dayChange"> {
  const out: Pick<Transaction, "mood" | "dayChange"> = {};
  if (meta?.mood) out.mood = meta.mood;
  if (meta?.dayChange !== undefined && Number.isFinite(meta.dayChange)) out.dayChange = Math.round(meta.dayChange * 100) / 100;
  return out;
}

export function buy(
  state: AppState,
  input: { symbol: string; shares: number; price: number },
  note = "",
  meta?: TradeMeta,
): AppState {
  const now = nowIso();
  const sym = input.symbol.trim().toUpperCase();
  // F29: a new position needs a ticker the price service can quote (an older holding can still be added to).
  if (!isTradableSymbol(sym) && !state.holdings.some((h) => h.symbol.toUpperCase() === sym)) {
    throw new TradeError("Prices aren't available for that ticker. Use a US ticker like AAPL or BRK.B.");
  }
  const cf = costFields("buy", input.price, meta);
  input = { ...input, price: cf.price };
  const result = computeBuy(state, { ...input, ...(cf.fee ? { fee: cf.fee } : {}) }, now, newId);
  // A brand-new position picks up the latest thesis already written for its symbol.
  const existingThesis = [...state.theses].reverse().find((t) => t.symbol.toUpperCase() === sym);
  if (existingThesis) {
    result.holdings = result.holdings.map((h) =>
      h.symbol.toUpperCase() === sym && !h.thesisId ? { ...h, thesisId: existingThesis.id } : h,
    );
  }
  const thesisId = result.holdings.find((h) => h.symbol.toUpperCase() === sym)?.thesisId;
  const tx: Transaction = {
    id: newId(),
    type: "buy",
    symbol: input.symbol.trim().toUpperCase(),
    shares: input.shares,
    price: input.price,
    amount: round2(input.shares * input.price),
    cashAfter: result.cash,
    note: note.slice(0, LIMITS.txNoteMax),
    ...metaFields(meta),
    ...(thesisId ? { thesisId } : {}),
    ...(cleanPlan(meta?.plan) ? { plan: cleanPlan(meta?.plan) as TradePlan } : {}),
    ...cf.extra,
    createdAt: now,
  };
  return commit({
    ...state,
    cash: result.cash,
    holdings: result.holdings,
    transactions: pushTransaction(state.transactions, tx),
  });
}

export function sell(
  state: AppState,
  input: { symbol: string; shares: number; price: number },
  note = "",
  meta?: TradeMeta,
): AppState {
  const now = nowIso();
  const thesisId = state.holdings.find((h) => h.symbol.toUpperCase() === input.symbol.trim().toUpperCase())?.thesisId;
  const cf = costFields("sell", input.price, meta);
  input = { ...input, price: cf.price };
  const result = computeSell(state, { ...input, ...(cf.fee ? { fee: cf.fee } : {}) }, now);
  const tx: Transaction = {
    id: newId(),
    type: "sell",
    symbol: input.symbol.trim().toUpperCase(),
    shares: input.shares,
    price: input.price,
    amount: round2(input.shares * input.price),
    realizedGain: result.realizedGain,
    cashAfter: result.cash,
    note: note.slice(0, LIMITS.txNoteMax),
    ...metaFields(meta),
    ...(thesisId ? { thesisId } : {}),
    ...cf.extra,
    createdAt: now,
  };
  return commit({
    ...state,
    cash: result.cash,
    holdings: result.holdings,
    transactions: pushTransaction(state.transactions, tx),
  });
}

// ---- Theses --------------------------------------------------------------

export function addThesis(
  state: AppState,
  input: { symbol: string; title: string; rationale: string; risks?: string; conviction?: number },
): AppState {
  const now = nowIso();
  const thesis: Thesis = {
    id: newId(),
    symbol: input.symbol.trim().toUpperCase(),
    title: input.title.trim(),
    rationale: input.rationale.trim(),
    risks: (input.risks ?? "").trim(),
    conviction: input.conviction ?? 3,
    createdAt: now,
    updatedAt: now,
  };
  // Auto-link any matching holding that has no thesis yet.
  const holdings = state.holdings.map((h) =>
    h.symbol.toUpperCase() === thesis.symbol && !h.thesisId ? { ...h, thesisId: thesis.id, updatedAt: now } : h,
  );
  return commit({ ...state, theses: [...state.theses, thesis], holdings });
}

export function updateThesis(
  state: AppState,
  id: string,
  patch: Partial<Pick<Thesis, "title" | "rationale" | "risks" | "conviction">>,
): AppState {
  const theses = state.theses.map((thesis) =>
    thesis.id === id
      ? {
          ...thesis,
          ...(patch.title !== undefined && patch.title.trim() ? { title: patch.title.trim().slice(0, 100) } : {}),
          ...(patch.rationale !== undefined && patch.rationale.trim() ? { rationale: patch.rationale.trim().slice(0, 4000) } : {}),
          ...(patch.risks !== undefined ? { risks: patch.risks.trim().slice(0, 2000) } : {}),
          ...(patch.conviction !== undefined ? { conviction: Math.min(5, Math.max(1, Math.round(patch.conviction))) } : {}),
          updatedAt: nowIso(),
        }
      : thesis,
  );
  return commit({ ...state, theses });
}

export function removeThesis(state: AppState, id: string): AppState {
  const holdings = state.holdings.map((h) => (h.thesisId === id ? { ...h, thesisId: undefined, updatedAt: nowIso() } : h));
  // Its stress-test exit alert goes with it (same rule as clearing the stress test:
  // an alert still waiting is removed, a triggered one stays as history).
  const alertId = state.theses.find((t) => t.id === id)?.stressTest?.alertId;
  const alerts = alertId ? state.alerts.filter((a) => !(a.id === alertId && a.status === "active")) : state.alerts;
  return commit({ ...state, theses: state.theses.filter((t) => t.id !== id), holdings, alerts });
}

export function linkHoldingToThesis(state: AppState, holdingId: string, thesisId: string | undefined): AppState {
  const holdings = state.holdings.map((h) =>
    h.id === holdingId ? { ...h, thesisId: thesisId || undefined, updatedAt: nowIso() } : h,
  );
  return commit({ ...state, holdings });
}

// ---- Profile -------------------------------------------------------------

export function setProfileName(state: AppState, name: string): AppState {
  return commit({ ...state, profileName: name.trim().slice(0, 40) });
}

export function completeOnboarding(state: AppState): AppState {
  if (state.onboardedAt) return state;
  return commit({ ...state, onboardedAt: nowIso() });
}

export type ProfileInput = {
  name?: string;
  /** Up to 3 picks each (extras and duplicates are dropped). */
  experiences?: readonly AppState["profile"]["experiences"][number][];
  focuses?: readonly AppState["profile"]["focuses"][number][];
  goals?: readonly AppState["profile"]["goals"][number][];
  avatarColor?: string;
};

/** Save profile fields. Marks the profile as set up (once) so the wizard won't reappear. */
export function saveProfile(state: AppState, input: ProfileInput): AppState {
  const profile = {
    ...state.profile,
    experiences: input.experiences !== undefined ? cleanPicks(input.experiences, EXPERIENCE_LEVELS) : state.profile.experiences,
    focuses: input.focuses !== undefined ? cleanPicks(input.focuses, FOCUS_AREAS) : state.profile.focuses,
    goals: input.goals !== undefined ? cleanPicks(input.goals, PRACTICE_GOALS) : state.profile.goals,
    avatarColor: input.avatarColor ?? state.profile.avatarColor,
  };
  return commit({
    ...state,
    profileName: (input.name ?? state.profileName).trim().slice(0, 40),
    profile,
    profileSetupAt: state.profileSetupAt ?? nowIso(),
  });
}

// ---- v4: settings, milestones, leagues -------------------------------------

export function updateSettings(state: AppState, patch: Partial<Settings>): AppState {
  return commit({ ...state, settings: { ...state.settings, ...patch } });
}

// ---- v5: post-trade review, practice goal ------------------------------------

/** Rate a closed trade 1–5 and note a lesson. Only sells can be reviewed; re-reviewing replaces the old review. */
export function reviewTrade(state: AppState, txId: string, input: { rating: number; lesson?: string }): AppState {
  // A reviewed sell that rolled off the activity list lives on in the journal (history.journal).
  const tx = state.transactions.find((t) => t.id === txId) ?? state.history.journal.find((t) => t.id === txId);
  if (!tx || tx.type !== "sell") throw new Error("Only a completed sell can be reviewed.");
  const rating = Math.round(input.rating);
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) throw new Error("Pick a rating from 1 to 5.");
  const review = { rating, lesson: (input.lesson ?? "").trim().slice(0, 500), reviewedAt: nowIso() };
  const add = (t: Transaction) => (t.id === txId ? { ...t, review } : t);
  return commit({ ...state, transactions: state.transactions.map(add), history: { ...state.history, journal: state.history.journal.map(add) } });
}

/** Every trade the journal can show: entries kept after rolling off the activity list, then the list itself (oldest first). */
export function journalTrades(state: Pick<AppState, "transactions" | "history">): Transaction[] {
  const live = new Set(state.transactions.map((t) => t.id));
  return [...state.history.journal.filter((t) => !live.has(t.id)), ...state.transactions];
}

/** v6: set the practice goals (up to 3; extras and duplicates are dropped). */
export function setPracticeGoals(state: AppState, goals: readonly AppState["profile"]["goals"][number][]): AppState {
  return commit({ ...state, profile: { ...state.profile, goals: cleanPicks(goals, PRACTICE_GOALS) } });
}

// ---- Starter (sample) portfolio --------------------------------------------

/** Notes on system-written starter records (the rebalance sell since Dec 29, 2026: starter-trim.ts). */
export const STARTER_NOTES = { deposit: "Starting balance", buy: "Opening position", rebalance: "Starter rebalance (20% guide)" } as const;

/** A transaction written by the sample starter portfolio (not a decision the user made). */
export function isStarterTx(tx: Pick<Transaction, "type" | "note">): boolean {
  return (
    (tx.type === "buy" && tx.note === STARTER_NOTES.buy) ||
    (tx.type === "deposit" && tx.note === STARTER_NOTES.deposit) ||
    (tx.type === "sell" && tx.note === STARTER_NOTES.rebalance)
  );
}

/** The cash a fresh start gives: the starter account's opening deposit (so the account size stays the same). */
export function freshStartCash(state: AppState): number {
  const dep = state.transactions.find((tx) => tx.type === "deposit" && tx.note === STARTER_NOTES.deposit);
  return dep ? dep.amount : (state.startingSize ?? DEFAULT_ACCOUNT_SIZE);
}

/**
 * The cash Start fresh offers, read from the live account: today's total value
 * (cash + holdings at current prices), rounded to whole dollars, so the account
 * keeps its size. Falls back to the opening deposit when no live total is known.
 */
export function freshStartAmount(state: AppState, accountTotal?: number): number {
  if (accountTotal !== undefined && Number.isFinite(accountTotal) && accountTotal >= 1) {
    return Math.min(LIMITS.maxMoney, Math.round(accountTotal));
  }
  return freshStartCash(state);
}

/** Show the "this is a sample starter portfolio" banner? Only while a seeded position is still held and it wasn't dismissed. */
export function showStarterNotice(state: AppState): boolean {
  if (state.achievements.starterNoticeDismissed) return false;
  const seeded = new Set(state.transactions.filter((tx) => tx.type === "buy" && tx.note === STARTER_NOTES.buy).map((tx) => (tx.symbol ?? "").toUpperCase()));
  return state.holdings.some((h) => seeded.has(h.symbol.toUpperCase()));
}

/**
 * Dec 25, 2026: show the one-time "Realistic mode is on" tip on the Trade page? Only while realistic mode
 * is on and applying (not paused by a friend league) and the tip wasn't dismissed. Accounts that have it
 * off never see it.
 */
export function showRealisticTip(state: Pick<AppState, "settings" | "leagues" | "achievements">): boolean {
  return Boolean(state.settings.realisticMode) && state.leagues.length === 0 && !state.achievements.realisticTipDismissed;
}

export function dismissRealisticTip(state: AppState): AppState {
  if (state.achievements.realisticTipDismissed) return state;
  return commit({ ...state, achievements: { ...state.achievements, realisticTipDismissed: true } });
}

/** Dec 28, 2026: save (or change) the daily check-in for a market date. */
export function recordCheckIn(state: AppState, input: { date: string; followed: boolean; note?: string }, now: number = Date.now()): AppState {
  const checkIns = withCheckIn(checkInsOf(state), input, now);
  return commit({ ...state, achievements: { ...state.achievements, checkIns } });
}

/** Dec 29, 2026: save (or replace) today's Discipline Score snapshot (achievements.scoreDays, max 90). */
export function recordScoreDay(state: AppState, day: ScoreDay): AppState {
  const scoreDays = withScoreDay(scoreDaysOf(state), day);
  return commit({ ...state, achievements: { ...state.achievements, scoreDays } });
}

/** Dec 29, 2026: set the Discipline Score goal (50–100), or clear it with null (goal off). */
export function setScoreGoal(state: AppState, goal: number | null): AppState {
  if (goal !== null && !isScoreGoal(goal)) throw new Error(`Pick a goal from ${SCORE_GOAL_MIN} to ${SCORE_GOAL_MAX}.`);
  const { scoreGoal: _old, ...rest } = state.achievements;
  void _old;
  return commit({ ...state, achievements: goal === null ? rest : { ...rest, scoreGoal: goal } });
}

/** Dec 29, 2026: keep an answer to the "Is this your plan, or the news?" prompt (achievements.newsChecks, max 60). */
export function recordNewsCheck(state: AppState, entry: NewsCheck): AppState {
  const newsChecks = withNewsCheck(state.achievements.newsChecks, entry);
  return commit({ ...state, achievements: { ...state.achievements, newsChecks } });
}

/** Dec 29, 2026: turn the news prompt off (true) or back on (false). */
export function setNewsNudgeOff(state: AppState, off: boolean): AppState {
  if (Boolean(state.achievements.newsNudgeOff) === off) return state;
  const { newsNudgeOff: _old, ...rest } = state.achievements;
  void _old;
  return commit({ ...state, achievements: off ? { ...rest, newsNudgeOff: true } : rest });
}

/** Dec 29, 2026: record one Compare Coach quiz answer (achievements.compareQuiz streak). */
export function recordCompareQuiz(state: AppState, correct: boolean): AppState {
  const compareQuiz = nextQuizStats(quizStatsOf(state.achievements), correct);
  return commit({ ...state, achievements: { ...state.achievements, compareQuiz } });
}

export function dismissStarterNotice(state: AppState): AppState {
  if (state.achievements.starterNoticeDismissed) return state;
  return commit({ ...state, achievements: { ...state.achievements, starterNoticeDismissed: true } });
}

/**
 * Replace the sample starter portfolio with a cash-only account. Keeps the profile,
 * settings, watchlist, alerts and badges; clears positions, theses, trades, orders,
 * performance history and report cards so nothing measures the sample.
 */
export function startFresh(state: AppState, cash: number = freshStartCash(state)): AppState {
  const amount = round2(cash);
  if (!Number.isFinite(amount) || amount <= 0 || amount > LIMITS.maxMoney) throw new Error("Choose a starting cash amount above $0.");
  const now = nowIso();
  const deposit: Transaction = { id: newId(), type: "deposit", amount, cashAfter: amount, note: "Fresh start", createdAt: now };
  return commit({
    ...state,
    cash: amount,
    holdings: [],
    theses: [],
    transactions: [deposit],
    history: emptyHistory() as LedgerHistory,
    orders: [],
    snapshots: [],
    reports: [],
    dips: [],
    replay: null,
    startingSize: amount,
    achievements: { ...state.achievements, starterNoticeDismissed: true },
  });
}

/** Record the highest Discipline Score milestone reached (never moves down). */
export function recordDisciplineMilestone(state: AppState, milestone: number): AppState {
  const prev = state.achievements.disciplineMilestone;
  if (prev !== null && milestone <= prev) return state;
  return commit({ ...state, achievements: { ...state.achievements, disciplineMilestone: milestone } });
}

export function rememberLeague(state: AppState, code: string): AppState {
  if (state.leagues.includes(code)) return state;
  if (state.leagues.length >= LIMITS.maxLeagues) throw new Error(`You can be in up to ${LIMITS.maxLeagues} leagues.`);
  return commit({ ...state, leagues: [...state.leagues, code] });
}

export function forgetLeague(state: AppState, code: string): AppState {
  if (!state.leagues.includes(code)) return state;
  return commit({ ...state, leagues: state.leagues.filter((c) => c !== code) });
}

// ---- Persistence ---------------------------------------------------------

export function serializeState(state: AppState): string {
  return JSON.stringify(state, null, 2);
}

/** The "Download backup" file: compact JSON (the pretty-printed form was up to ~14% larger and could pass the import limit, F03). */
export function exportStateJson(state: AppState): string {
  return JSON.stringify(state);
}

/** The commission realistic mode first shipped with (Dec 25, 2026, before $0 became the default). */
const LEGACY_COMMISSION = 1;

/**
 * Saved accounts that still have realistic mode OFF and exactly the old $1 commission get $0, so turning
 * it on costs the same as for new accounts ($0 + 0.05% market slippage). An account can't record whether
 * $1 was typed or inherited, so any off + $1 account is moved; accounts with it ON keep their fee, and
 * any other amount is kept.
 */
export function dropLegacyCommission(state: AppState): AppState {
  const st = state.settings;
  if (st.realisticMode || st.commission !== LEGACY_COMMISSION) return state;
  return { ...state, settings: { ...st, commission: LIMITS.commissionDefault } };
}

/** Accepts unknown data (e.g. an imported file, older localStorage, or a Sentia account save) and upgrades it. */
export function migrateUnknown(raw: unknown): AppState | null {
  const current = AppStateSchema.safeParse(raw);
  if (current.success) return dropLegacyCommission(current.data);

  if (raw && typeof raw === "object" && "version" in raw) {
    let data = raw as Record<string, unknown>;
    // Step through each migration in order: v1 → v2 → … → v8.
    if (data.version === 1) data = migrateV1(data);
    if (data.version === 2) data = migrateV2(data);
    if (data.version === 3) data = migrateV3(data);
    if (data.version === 4) data = migrateV4(data);
    if (data.version === 5) data = migrateV5(data);
    if (data.version === 6) data = migrateV6(data);
    if (data.version === 7) data = migrateV7(data);
    if (data.version === SCHEMA_VERSION) {
      const migrated = AppStateSchema.safeParse(data);
      if (migrated.success) return dropLegacyCommission(migrated.data);
    }
  }
  return null;
}

function migrateV1(v1: Record<string, unknown>): Record<string, unknown> {
  const nowFallback = nowIso();
  const holdings = Array.isArray(v1.holdings) ? v1.holdings : [];
  const theses = Array.isArray(v1.theses) ? v1.theses : [];

  // Fields no longer in the schema (goals, gamification, etc.) are stripped on parse.
  return {
    ...v1,
    version: 2,
    transactions: [],
    holdings: holdings.map((h) => {
      const holding = h as Record<string, unknown>;
      return { ...holding, updatedAt: holding.updatedAt ?? holding.createdAt ?? nowFallback };
    }),
    theses: theses.map((t) => {
      const thesis = t as Record<string, unknown>;
      return { ...thesis, conviction: thesis.conviction ?? 3 };
    }),
  };
}

/** v2 → v3: adds watchlist, price alerts, pending orders and performance snapshots (all empty). */
function migrateV2(v2: Record<string, unknown>): Record<string, unknown> {
  return {
    ...v2,
    version: 3,
    watchlist: Array.isArray(v2.watchlist) ? v2.watchlist : [],
    alerts: Array.isArray(v2.alerts) ? v2.alerts : [],
    orders: Array.isArray(v2.orders) ? v2.orders : [],
    snapshots: Array.isArray(v2.snapshots) ? v2.snapshots : [],
  };
}

/**
 * v3 → v4: adds settings (celebrations/haptics on), achievements (not yet
 * baselined), an empty Time Machine session/history and no leagues. Existing
 * trades simply have no mood/dayChange/thesisId and theses no stress test.
 */
function migrateV3(v3: Record<string, unknown>): Record<string, unknown> {
  return {
    ...v3,
    version: 4,
    settings: { celebrations: true, haptics: true },
    achievements: { disciplineMilestone: null },
    replay: null,
    replayHistory: [],
    leagues: [],
  };
}

/**
 * v4 → v5: adds the practice goal (unset), the pre-trade checklist (on) and phone
 * notifications (off) settings, and empty weekly reports, badges and dip tracking.
 * Existing trades simply have no plan or review.
 */
function migrateV4(v4: Record<string, unknown>): Record<string, unknown> {
  const settings = v4.settings && typeof v4.settings === "object" ? (v4.settings as Record<string, unknown>) : {};
  const profile = v4.profile && typeof v4.profile === "object" ? (v4.profile as Record<string, unknown>) : {};
  return {
    ...v4,
    version: 5,
    profile: { experience: null, focus: null, avatarColor: DEFAULT_PROFILE.avatarColor, ...profile, goal: null },
    settings: { ...DEFAULT_SETTINGS, ...settings },
    reports: [],
    badges: [],
    dips: [],
  };
}

/** One saved single value (v5) → a 0- or 1-item list, keeping any list already there. */
function toPickList(list: unknown, single: unknown): unknown[] {
  if (Array.isArray(list)) return list;
  return single === null || single === undefined || single === "" ? [] : [single];
}

/**
 * v5 → v6: the setup questions became multi-select (up to 3). The single
 * `experience`, `focus` and `goal` values become 1-item `experiences`, `focuses`
 * and `goals` lists, so no answer is lost. Unknown values are dropped.
 */
export function migrateV5(v5: Record<string, unknown>): Record<string, unknown> {
  const profile = v5.profile && typeof v5.profile === "object" ? (v5.profile as Record<string, unknown>) : {};
  const { experience, focus, goal, ...rest } = profile;
  return {
    ...v5,
    version: 6,
    profile: {
      ...rest,
      avatarColor: typeof rest.avatarColor === "string" ? rest.avatarColor : DEFAULT_PROFILE.avatarColor,
      experiences: cleanPicks(toPickList(rest.experiences, experience), EXPERIENCE_LEVELS),
      focuses: cleanPicks(toPickList(rest.focuses, focus), FOCUS_AREAS),
      goals: cleanPicks(toPickList(rest.goals, goal), PRACTICE_GOALS),
    },
  };
}

/**
 * v6 → v7 (Dec 25, 2026): adds the chosen starting account size and the list of earlier runs.
 * An older save never recorded a size, so it is read from the deposit that opened the current
 * account (the starter "Starting balance" or a "Fresh start"); null when that rolled off the list.
 * Nothing else changes: money, positions, trades and history load exactly as saved.
 */
export function migrateV6(v6: Record<string, unknown>): Record<string, unknown> {
  return { ...v6, version: 7, startingSize: inferStartingSize(v6.transactions), pastRuns: [] };
}

/**
 * v7 → v8 (Dec 25, 2026): filled orders and their trades get an exact link (order.txId and
 * trade.orderId), and Settings gain realistic mode (off; the schema fills its defaults). Orders saved
 * before v8 never stored their trade, so each filled order is linked to the one trade that matches it
 * (same symbol and side, made within 5 seconds of the fill, same shares and price); an order with no
 * single match stays unlinked and trade edits fall back to that same match. Money, positions and
 * trades load exactly as saved.
 */
export function migrateV7(v7: Record<string, unknown>): Record<string, unknown> {
  const orders = Array.isArray(v7.orders) ? (v7.orders as Record<string, unknown>[]) : [];
  const txs = Array.isArray(v7.transactions) ? (v7.transactions as Record<string, unknown>[]) : [];
  const linked = linkFilledOrders(orders, txs);
  return { ...v7, version: 8, orders: linked.orders, transactions: linked.transactions };
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);

/** The best-guess trade a filled order produced (pre-v8 data only): exactly one candidate, else null. */
export function guessOrderTrade<T extends Record<string, unknown>>(order: Record<string, unknown>, txs: T[], taken?: ReadonlySet<string>): T | null {
  if (order.status !== "filled" || typeof order.filledAt !== "string") return null;
  const at = Date.parse(order.filledAt);
  if (Number.isNaN(at)) return null;
  const sym = String(order.symbol ?? "").toUpperCase();
  const hits = txs.filter(
    (t) =>
      isObj(t) &&
      t.type === order.side &&
      String(t.symbol ?? "").toUpperCase() === sym &&
      typeof t.createdAt === "string" &&
      Math.abs(Date.parse(t.createdAt) - at) <= 5000 &&
      Math.abs(num(t.price) - num(order.fillPrice)) < 0.005 &&
      Math.abs(num(t.shares) - num(order.shares)) < 1e-6 &&
      !(taken?.has(String(t.id))) &&
      !t.orderId,
  );
  return hits.length === 1 ? (hits[0] as T) : null;
}

/** Link each unlinked filled order to its one matching trade (both ways). Returns the same arrays when nothing links. */
export function linkFilledOrders<O extends Record<string, unknown>, T extends Record<string, unknown>>(orders: O[], txs: T[]): { orders: O[]; transactions: T[] } {
  const taken = new Set<string>(orders.filter((o) => isObj(o) && typeof o.txId === "string").map((o) => String(o.txId)));
  const pairs = new Map<string, string>(); // order id → tx id
  for (const o of orders) {
    if (!isObj(o) || o.txId) continue;
    const tx = guessOrderTrade(o, txs, taken);
    if (!tx) continue;
    taken.add(String(tx.id));
    pairs.set(String(o.id), String(tx.id));
  }
  if (!pairs.size) return { orders, transactions: txs };
  const byTx = new Map([...pairs].map(([o, t]) => [t, o]));
  return {
    orders: orders.map((o) => (isObj(o) && pairs.has(String(o.id)) ? { ...o, txId: pairs.get(String(o.id)) } : o)),
    transactions: txs.map((t) => (isObj(t) && byTx.has(String(t.id)) ? { ...t, orderId: byTx.get(String(t.id)) } : t)),
  };
}

/** The amount of the latest opening deposit ("Starting balance" / "Fresh start"), or null. */
export function inferStartingSize(transactions: unknown): number | null {
  if (!Array.isArray(transactions)) return null;
  let best: { amount: number; at: number } | null = null;
  for (const raw of transactions) {
    if (!raw || typeof raw !== "object") continue;
    const tx = raw as Record<string, unknown>;
    if (tx.type !== "deposit" || (tx.note !== STARTER_NOTES.deposit && tx.note !== "Fresh start")) continue;
    const amount = typeof tx.amount === "number" && Number.isFinite(tx.amount) ? tx.amount : 0;
    const at = typeof tx.createdAt === "string" ? Date.parse(tx.createdAt) : NaN;
    if (amount <= 0 || amount > LIMITS.maxMoney || Number.isNaN(at)) continue;
    if (!best || at >= best.at) best = { amount, at };
  }
  return best ? best.amount : null;
}

/** The current run's starting size: the one the user chose, else the opening deposit (older saves). */
export function startingSizeOf(state: Pick<AppState, "startingSize" | "transactions">): number | null {
  return state.startingSize ?? inferStartingSize(state.transactions);
}

/** Parse saved data; null when it is missing, not JSON, or not a readable Sentia state. */
export function parseStoredState(raw: string | null): AppState | null {
  if (!raw) return null;
  try {
    return migrateUnknown(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

type SavedStore = Pick<Storage, "getItem" | "setItem">;

/**
 * The guest workspace saved on this device: the current key first, then the pre-rebrand keys, so an
 * upgrade from an older build carries the data over. Storage that throws (site data blocked) reads as
 * "nothing saved".
 */
export function readSavedState(store: Pick<Storage, "getItem"> | null): string | null {
  if (!store) return null;
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (raw) return raw;
    for (const key of LEGACY_STORAGE_KEYS) {
      const legacy = store.getItem(key);
      if (legacy) return legacy;
    }
  } catch {
    // fall through
  }
  return null;
}

export type SavedStateOutcome = "empty" | "loaded" | "backed-up" | "blocked";

/**
 * Load saved guest data. Data this version can't read (corrupt, or written by a newer Sentia) is copied
 * to UNREADABLE_BACKUP_KEY before a fresh workspace replaces it ("backed-up"). When the copy can't be
 * made ("blocked"), the caller must not write over the original, so the only copy is never destroyed.
 */
export function recoverSavedState(raw: string | null, store: SavedStore | null): { state: AppState; outcome: SavedStateOutcome } {
  if (!raw) return { state: createInitialState(), outcome: "empty" };
  const parsed = parseStoredState(raw);
  if (parsed) return { state: parsed, outcome: "loaded" };
  let backedUp = false;
  try {
    store?.setItem(UNREADABLE_BACKUP_KEY, raw);
    backedUp = store?.getItem(UNREADABLE_BACKUP_KEY) === raw;
  } catch {
    backedUp = false;
  }
  return { state: createInitialState(), outcome: backedUp ? "backed-up" : "blocked" };
}

export function loadStateFromString(raw: string | null): AppState {
  return parseStoredState(raw) ?? createInitialState();
}

export function importStateJson(raw: string): AppState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("That file isn't valid JSON. Choose a Sentia backup (.json) exported from Settings.");
  }
  const migrated = migrateUnknown(parsed);
  if (!migrated) throw new Error("This file is not a valid Sentia backup.");
  return migrated;
}

/** Add or replace a week's report card (newest first, capped). */
export function upsertReport(reports: WeeklyReport[], report: WeeklyReport): WeeklyReport[] {
  const rest = reports.filter((r) => r.week !== report.week);
  return [report, ...rest].sort((a, b) => (a.week < b.week ? 1 : -1)).slice(0, LIMITS.maxReports);
}
