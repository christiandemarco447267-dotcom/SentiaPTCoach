import { z } from "@/lib/zod";
import { lazyParser } from "./lazy-schema";
import { LEAGUE_CODE_RE, LIMITS, SYMBOL_REGEX } from "./validation";

export const SCHEMA_VERSION = 8 as const;

// "order" is an informational ledger entry (e.g. a pending order rejected at fill time, or a trade
// from another device that was no longer possible); it moves no money. "split" (Dec 23, 2026) is a
// stock split: `shares` held when it took effect times `ratio` new shares each, same cost basis.
export const TRANSACTION_TYPES = ["buy", "sell", "deposit", "withdraw", "order", "split"] as const;

export const MOODS = ["confident", "anxious", "bored", "excited", "calm"] as const;
export type Mood = (typeof MOODS)[number];

/**
 * Self-reported experience picks (v6: multi-select, up to 3). The first three are
 * the original v5 answers; the rest are extra signals that sharpen the level estimate.
 */
export const EXPERIENCE_LEVELS = ["new", "some", "experienced", "paper", "retirement", "active"] as const;
export type ExperienceSignal = (typeof EXPERIENCE_LEVELS)[number];
export const FOCUS_AREAS = ["learn", "discipline", "growth", "explore"] as const;
export type FocusArea = (typeof FOCUS_AREAS)[number];
/** v5: the practice goal picked in the guided first session (v6: up to 3). */
export const PRACTICE_GOALS = ["beat-market", "plan", "diversify", "learn"] as const;
export type PracticeGoal = (typeof PRACTICE_GOALS)[number];

/** v6: every setup question allows up to this many picks. */
export const MAX_SETUP_PICKS = 3;

export const ALERT_DIRECTIONS = ["above", "below"] as const;
export const ALERT_STATUSES = ["active", "triggered"] as const;

export const ORDER_SIDES = ["buy", "sell"] as const;
export const ORDER_TYPES = ["limit", "stop"] as const;
export const ORDER_STATUSES = ["open", "filled", "cancelled", "rejected"] as const;

export const LEAGUE_CODE_REGEX = LEAGUE_CODE_RE;

// Plain literal (no Profile annotation) so the schema builder can use it without a type cycle.
const PROFILE_DEFAULTS = { experiences: [], focuses: [], avatarColor: "#0d9488", goals: [] };
export const DEFAULT_PROFILE: Profile = PROFILE_DEFAULTS;

export const DEFAULT_SETTINGS = {
  celebrations: true,
  haptics: true,
  preTradeChecklist: true,
  alertNotifications: false,
  // Saved accounts with no realistic-mode settings (v7 and older) load with it OFF and $0 commission
  // (0.05% market slippage), so turning it on costs the same as for new accounts. New accounts use
  // NEW_ACCOUNT_SETTINGS (realistic mode ON).
  realisticMode: false,
  commission: LIMITS.commissionDefault,
  slippagePct: LIMITS.slippageDefaultPct,
} as const;

/**
 * Settings for a brand-new account (first visit, sign-up demo, Reset workspace): realistic mode ON with
 * $0 commission and 0.05% market-order slippage. Never applied to an account that was already saved.
 */
export const NEW_ACCOUNT_SETTINGS = {
  ...DEFAULT_SETTINGS,
  realisticMode: true,
} as const;

export type Holding = z.infer<Schemas["HoldingSchema"]>;
export type StressTest = z.infer<Schemas["StressTestSchema"]>;
export type Thesis = z.infer<Schemas["ThesisSchema"]>;
export type TradePlan = z.infer<Schemas["TradePlanSchema"]>;
export type TradeReview = z.infer<Schemas["TradeReviewSchema"]>;
export type Transaction = z.infer<Schemas["TransactionSchema"]>;
export type TxEdit = z.infer<Schemas["TxEditSchema"]>;
export type LedgerHistory = z.infer<Schemas["LedgerHistorySchema"]>;
export type Profile = z.infer<Schemas["ProfileSchema"]>;
export type PriceAlert = z.infer<Schemas["PriceAlertSchema"]>;
export type PendingOrder = z.infer<Schemas["PendingOrderSchema"]>;
export type PerfSnapshot = z.infer<Schemas["PerfSnapshotSchema"]>;
export type ReplayTrade = z.infer<Schemas["ReplayTradeSchema"]>;
export type ReplaySession = z.infer<Schemas["ReplaySessionSchema"]>;
export type ReplayResult = z.infer<Schemas["ReplayResultSchema"]>;
export type Settings = z.infer<Schemas["SettingsSchema"]>;
export type ReportTrade = z.infer<Schemas["ReportTradeSchema"]>;
export type WeeklyReport = z.infer<Schemas["WeeklyReportSchema"]>;
export type Badge = z.infer<Schemas["BadgeSchema"]>;
export type DipWatch = z.infer<Schemas["DipWatchSchema"]>;
export type PastRun = z.infer<Schemas["PastRunSchema"]>;
export type AppState = z.infer<Schemas["AppStateSchema"]>;

// ---- Zod schemas (built lazily; see getSchemas() below) ----------------------

function buildSchemas() {
  const isoDate = z.string().datetime();
  const uuid = z.string().uuid();
  const HoldingSchema = z.object({
    id: uuid,
    symbol: z.string().trim().min(1).max(LIMITS.symbolMax).regex(SYMBOL_REGEX, "Invalid ticker symbol"),
    name: z.string().trim().min(1).max(LIMITS.nameMax),
    shares: z.number().positive().max(LIMITS.maxShares),
    avgCost: z.number().nonnegative().max(LIMITS.maxPrice),
    /** Dec 23, 2026: total cost in dollars (avgCost × shares before rounding); absent on older saves. */
    costBasis: z.number().nonnegative().max(LIMITS.maxMoney * 10).optional(),
    thesisId: uuid.optional(),
    createdAt: isoDate,
    updatedAt: isoDate,
  });

  // ---- v4: optional mood tag on trades -------------------------------------

  // ---- v4: thesis stress test ---------------------------------------------------

  const StressTestSchema = z.object({
    /** "What would prove this wrong?" */
    disproof: z.string().trim().min(1).max(LIMITS.risksMax),
    /** Optional exit trigger price, watched in the direction given. */
    exitPrice: z.number().positive().max(LIMITS.maxPrice).optional(),
    exitDirection: z.enum(["above", "below"]).default("below"),
    /** Free-text exit condition (e.g. "two quarters of falling margins"). */
    exitCondition: z.string().trim().max(LIMITS.planTextMax).default(""),
    /** Price alert created from this stress test, if any. */
    alertId: uuid.optional(),
    createdAt: isoDate,
  });

  const ThesisSchema = z.object({
    id: uuid,
    symbol: z.string().trim().min(1).max(LIMITS.symbolMax).regex(SYMBOL_REGEX, "Invalid ticker symbol"),
    title: z.string().trim().min(1).max(LIMITS.titleMax),
    rationale: z.string().trim().min(1).max(LIMITS.rationaleMax),
    risks: z.string().trim().max(LIMITS.risksMax).default(""),
    conviction: z.number().int().min(1).max(5).default(3),
    stressTest: StressTestSchema.optional(),
    createdAt: isoDate,
    updatedAt: isoDate,
  });

  // ---- v5: pre-trade plan (checklist answers) and post-trade review -------------------

  const TradePlanSchema = z.object({
    /** Why am I buying? */
    why: z.string().trim().min(1).max(LIMITS.planTextMax),
    /** Exit plan: when will I sell (target, stop, or thesis break)? */
    exit: z.string().trim().min(1).max(LIMITS.planTextMax),
    /** Dollars I'm prepared to lose on this trade. */
    risk: z.number().nonnegative().max(LIMITS.maxMoney),
  });

  const TradeReviewSchema = z.object({
    rating: z.number().int().min(1).max(5),
    lesson: z.string().trim().max(LIMITS.reviewLessonMax).default(""),
    reviewedAt: isoDate,
  });

  /** One correction of a filled trade: when it was made and the values it replaced. */
  const TxEditSchema = z.object({
    at: isoDate,
    shares: z.number().positive().max(LIMITS.maxShares),
    price: z.number().positive().max(LIMITS.maxPrice),
    amount: z.number().nonnegative().max(LIMITS.maxMoney),
    realizedGain: z.number().optional(),
  });

  const TransactionSchema = z.object({
    id: uuid,
    type: z.enum(TRANSACTION_TYPES),
    symbol: z.string().trim().min(1).max(LIMITS.symbolMax).optional(),
    shares: z.number().positive().max(LIMITS.maxShares).optional(),
    price: z.number().nonnegative().max(LIMITS.maxPrice).optional(),
    amount: z.number().nonnegative().max(LIMITS.maxMoney),
    realizedGain: z.number().optional(),
    cashAfter: z.number().nonnegative().max(LIMITS.maxMoney),
    note: z.string().trim().max(LIMITS.txNoteMax).default(""),
    /** v4: optional mood the user tagged the trade with. */
    mood: z.enum(MOODS).optional(),
    /** v4: the symbol's day change (%) when the trade was placed, if a quote was available (used by Bias Radar). */
    dayChange: z.number().min(-100).max(10_000).optional(),
    /** v4: thesis linked to the position at trade time (celebrations, share cards). */
    thesisId: uuid.optional(),
    /** v5: pre-trade checklist answers (buys). */
    plan: TradePlanSchema.optional(),
    /** v5: post-trade review (sells). */
    review: TradeReviewSchema.optional(),
    /** Dec 23, 2026: new shares per old share on a "split" entry (2 = two-for-one, 0.1 = one-for-ten). */
    ratio: z.number().positive().max(1000).optional(),
    /** v7 (Dec 25, 2026): a filled buy/sell the user corrected; each entry keeps the values it replaced (first = original). */
    edits: z.array(TxEditSchema).max(LIMITS.maxTxEdits).optional(),
    /** v8 (Dec 25, 2026): realistic mode's commission paid on this trade, in dollars (cash moved = amount ± fee). */
    fee: z.number().nonnegative().max(LIMITS.commissionMax).optional(),
    /** v8: realistic mode's slippage on this market trade, in % (the price is already the worse fill). */
    slippagePct: z.number().nonnegative().max(LIMITS.slippageMaxPct).optional(),
    /** v8: the limit/stop order that filled into this trade. */
    orderId: uuid.optional(),
    createdAt: isoDate,
  });

  /** Dec 23, 2026: what rolled off the 1,000-entry activity list (ledger.ts rollActivity). */
  const LedgerHistorySchema = z.object({
    trimmed: z.number().int().nonnegative().default(0),
    realized: z.number().min(-LIMITS.maxMoney * 10).max(LIMITS.maxMoney * 10).default(0),
    netFlow: z.number().min(-LIMITS.maxMoney * 10).max(LIMITS.maxMoney * 10).default(0),
    /** Buys with a plan and reviewed sells that rolled off (the journal keeps them). */
    journal: z.array(TransactionSchema).max(LIMITS.maxJournal).default([]),
  });

  /** An array of distinct enum picks, at most MAX_SETUP_PICKS long (extras and duplicates are dropped, never rejected). */
  function picks<T extends readonly [string, ...string[]]>(values: T) {
    return z
      .array(z.enum(values))
      .default([])
      .transform((list) => [...new Set(list)].slice(0, MAX_SETUP_PICKS));
  }

  const ProfileSchema = z.object({
    /** v6 (was `experience`, a single value in v5). */
    experiences: picks(EXPERIENCE_LEVELS),
    /** v6 (was `focus`). */
    focuses: picks(FOCUS_AREAS),
    avatarColor: z.string().trim().max(9).default("#0d9488"),
    /** v6 (was `goal`). */
    goals: picks(PRACTICE_GOALS),
  });

  const symbolField = z.string().trim().min(1).max(LIMITS.symbolMax).regex(SYMBOL_REGEX, "Invalid ticker symbol");

  // ---- v3: watchlist + price alerts ----------------------------------------

  const PriceAlertSchema = z.object({
    id: uuid,
    symbol: symbolField,
    direction: z.enum(ALERT_DIRECTIONS),
    price: z.number().positive().max(LIMITS.maxPrice),
    status: z.enum(ALERT_STATUSES).default("active"),
    createdAt: isoDate,
    triggeredAt: isoDate.optional(),
    triggeredPrice: z.number().nonnegative().max(LIMITS.maxPrice).optional(),
  });

  // ---- v3: pending limit / stop orders --------------------------------------

  const PendingOrderSchema = z.object({
    id: uuid,
    symbol: symbolField,
    side: z.enum(ORDER_SIDES),
    type: z.enum(ORDER_TYPES),
    shares: z.number().positive().max(LIMITS.maxShares),
    /** Limit price (limit orders) or stop/trigger price (stop orders). */
    triggerPrice: z.number().positive().max(LIMITS.maxPrice),
    status: z.enum(ORDER_STATUSES).default("open"),
    createdAt: isoDate,
    updatedAt: isoDate,
    filledAt: isoDate.optional(),
    fillPrice: z.number().nonnegative().max(LIMITS.maxPrice).optional(),
    reason: z.string().trim().max(LIMITS.orderReasonMax).optional(),
    /** Pre-trade checklist answers for a limit/stop buy, saved on the buy when it fills. */
    plan: TradePlanSchema.optional(),
    /** Dec 25, 2026: when the user last edited this order while it was open (absent = never edited). */
    editedAt: isoDate.optional(),
    /** v8 (Dec 25, 2026): the trade this order filled into (exact link; older fills are matched by time and price). */
    txId: uuid.optional(),
  });

  // ---- v3: performance snapshots (portfolio vs. SPY) -------------------------

  const PerfSnapshotSchema = z.object({
    t: isoDate,
    /** Total portfolio value (cash + positions at market). */
    value: z.number().nonnegative().max(LIMITS.maxMoney * 10),
    /** SPY price at the same moment, from the same market feed. */
    spy: z.number().positive().max(LIMITS.maxPrice),
    /** Net external cash flow (deposits − withdrawals) since the previous snapshot. */
    flow: z.number().min(-LIMITS.maxMoney).max(LIMITS.maxMoney).default(0),
    /** Price feed the snapshot was valued with. Absent on older snapshots, which were all simulated ("demo"). */
    src: z.enum(["live", "demo"]).optional(),
    /** Dec 23, 2026: time-weighted index at this point (100 = first point), so thinning old points can't change the return. */
    idx: z.number().positive().max(1e12).optional(),
  });

  // ---- v4: Time Machine replay sessions (separate practice account) ---------------

  const ReplayTradeSchema = z.object({
    day: z.number().int().nonnegative().max(10_000),
    side: z.enum(ORDER_SIDES),
    symbol: symbolField,
    shares: z.number().positive().max(LIMITS.maxShares),
  });

  const ReplaySessionSchema = z.object({
    id: uuid,
    scenarioId: z.string().trim().min(1).max(40),
    startCash: z.number().positive().max(LIMITS.maxMoney),
    /** Index into the scenario's trading days (the "today" of the replay). */
    dayIndex: z.number().int().nonnegative().max(10_000),
    trades: z.array(ReplayTradeSchema).max(LIMITS.maxReplayTrades).default([]),
    startedAt: isoDate,
    finishedAt: isoDate.optional(),
  });

  const ReplayResultSchema = z.object({
    scenarioId: z.string().trim().min(1).max(40),
    returnPct: z.number().min(-100).max(100_000),
    spyReturnPct: z.number().min(-100).max(100_000),
    maxDrawdownPct: z.number().min(0).max(100),
    trades: z.number().int().nonnegative(),
    finishedAt: isoDate,
  });

  const SettingsSchema = z.object({
    /** Confetti on wins and milestones (always skipped when the OS asks for reduced motion). */
    celebrations: z.boolean().default(true),
    /** Short vibration on supported phones. */
    haptics: z.boolean().default(true),
    /** v5: ask the 3 pre-trade questions before a market buy. */
    preTradeChecklist: z.boolean().default(true),
    /** v5: mirror price alerts and order fills to system (phone) notifications. */
    alertNotifications: z.boolean().default(false),
    /**
     * v8 (Dec 25, 2026): realistic mode adds a commission to every new trade and slippage to market
     * orders. On for new accounts (NEW_ACCOUNT_SETTINGS); saved accounts missing it load with it off.
     * Paused (and locked) while the account is in a friend league.
     */
    realisticMode: z.boolean().default(false),
    /** Dollars per trade, $0–$10. */
    commission: z.number().min(0).max(LIMITS.commissionMax).default(LIMITS.commissionDefault),
    /** Percent worse fill on market orders, 0–1%. */
    slippagePct: z.number().min(0).max(LIMITS.slippageMaxPct).default(LIMITS.slippageDefaultPct),
  });

  const AchievementsSchema = z.object({
    /** Highest Discipline Score milestone already recorded (null = not yet baselined). */
    disciplineMilestone: z.number().int().min(0).max(100).nullable().default(null),
    /** The "sample starter portfolio" banner was dismissed (kept, or replaced with cash). */
    starterNoticeDismissed: z.boolean().optional(),
    /**
     * Dec 29, 2026: the once-per-account 20% starter VTI decision (starter-trim.ts): "trimmed" (sold down
     * to 20%), "offered" (Trim card shown instead) or "none". Optional, no version bump.
     */
    starterTrim20: z.enum(["trimmed", "offered", "none"]).optional(),
    /** Dec 29, 2026: the "VTI is X% … Trim to 20%?" card was dismissed. */
    starterTrimCardDismissed: z.boolean().optional(),
    /** Dec 25, 2026: the one-time "Realistic mode is on" tip on the Trade page was dismissed (optional, no version bump). */
    realisticTipDismissed: z.boolean().optional(),
    /** Dec 28, 2026: daily check-ins (New York market date, stuck to plan?, optional note); optional, no version bump. */
    checkIns: z
      .array(
        z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          followed: z.boolean(),
          note: z.string().trim().max(200).optional(),
          at: isoDate,
        }),
      )
      .max(130)
      .optional(),
    /**
     * Dec 29, 2026: one Discipline Score snapshot per market day (date, score, the five parts,
     * coverage %, top position weights on the newest two); optional, no version bump, max 90.
     */
    scoreDays: z
      .array(
        z.object({
          d: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          s: z.number().int().min(0).max(100),
          p: z.array(z.number().min(0).max(20)).length(5),
          tc: z.number().min(0).max(100),
          rc: z.number().min(0).max(100),
          w: z.array(z.object({ k: z.string().trim().min(1).max(12), v: z.number().min(0).max(100) })).max(12).optional(),
        }),
      )
      .max(90)
      .optional(),
    /** Dec 29, 2026: Discipline Score goal (50–100; none = off). Optional, no version bump. */
    scoreGoal: z.number().int().min(50).max(100).optional(),
    /**
     * Dec 29, 2026: answers to the "Is this your plan, or the news?" prompt before a trade or basket add
     * (stock, time, plan|think, basket?, minutes after the headline); optional, no version bump, max 60.
     */
    newsChecks: z
      .array(
        z.object({
          s: symbolField,
          at: isoDate,
          c: z.enum(["plan", "think"]),
          k: z.literal("basket").optional(),
          m: z.number().int().min(0).max(1440).optional(),
        }),
      )
      .max(60)
      .optional(),
    /** Dec 29, 2026: the user turned the news prompt off ("Don't ask again" / Settings). */
    newsNudgeOff: z.boolean().optional(),
    /** Dec 29, 2026: Compare Coach "Quiz me" streak (optional, no version bump). */
    compareQuiz: z
      .object({
        streak: z.number().int().min(0).max(100_000),
        best: z.number().int().min(0).max(100_000),
        answered: z.number().int().min(0).max(100_000),
        correct: z.number().int().min(0).max(100_000),
      })
      .optional(),
  });

  // ---- v5: weekly report cards, badges and "hold through a dip" tracking ----------

  const ReportTradeSchema = z.object({
    symbol: symbolField,
    gain: z.number().min(-LIMITS.maxMoney).max(LIMITS.maxMoney),
    gainPct: z.number().min(-100).max(100_000).nullable(),
  });

  const WeeklyReportSchema = z.object({
    /** Local date (YYYY-MM-DD) of the Monday the week starts on. */
    week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    grade: z.enum(["A", "B", "C", "D", "F"]),
    score: z.number().int().min(0).max(100),
    returnPct: z.number().min(-100).max(100_000).nullable(),
    spyReturnPct: z.number().min(-100).max(100_000).nullable(),
    trades: z.number().int().nonnegative().max(100_000),
    best: ReportTradeSchema.nullable(),
    worst: ReportTradeSchema.nullable(),
    notes: z.array(z.string().trim().max(240)).max(6),
    tip: z.string().trim().min(1).max(LIMITS.reportTipMax),
    tipSource: z.enum(["coach", "ai"]),
    createdAt: isoDate,
    /** v8 (Dec 25, 2026): when the card's numbers were recomputed after a trade in its week was edited. */
    updatedAt: isoDate.optional(),
    updatedReason: z.enum(["trade-edit"]).optional(),
  });

  const BadgeSchema = z.object({
    /** Challenge id, plus ":<period>" for repeatable ones (e.g. "beat-spy-month:2026-10"). */
    id: z.string().regex(/^[a-z0-9-]{1,40}(:[0-9-]{4,10})?$/),
    earnedAt: isoDate,
  });

  const DipWatchSchema = z.object({
    holdingId: uuid,
    symbol: symbolField,
    /** When the position was first seen 5%+ below its cost. */
    dipAt: isoDate,
    /** Worst drawdown seen vs cost, in % (negative). */
    dipPct: z.number().min(-100).max(0),
  });

  // ---- v7: chosen starting account size and archived earlier runs ---------------------

  const PastRunHoldingSchema = z.object({
    symbol: symbolField,
    shares: z.number().positive().max(LIMITS.maxShares),
    avgCost: z.number().nonnegative().max(LIMITS.maxPrice),
  });

  /** An earlier run, kept when the user changed their account size (Settings → Change account size). */
  const PastRunSchema = z.object({
    id: uuid,
    /** The run's starting account size (null when an older save never recorded it). */
    startingSize: z.number().positive().max(LIMITS.maxMoney).nullable(),
    startedAt: isoDate,
    endedAt: isoDate,
    /** Account value (cash + positions) when the run ended; null when it wasn't known. */
    endValue: z.number().nonnegative().max(LIMITS.maxMoney * 10).nullable(),
    /** Time-weighted return over the run (deposits/withdrawals excluded), or the simple return vs the starting size. */
    returnPct: z.number().min(-100).max(100_000).nullable(),
    spyReturnPct: z.number().min(-100).max(100_000).nullable(),
    realized: z.number().min(-LIMITS.maxMoney * 10).max(LIMITS.maxMoney * 10).default(0),
    trades: z.number().int().nonnegative().max(1_000_000).default(0),
    holdings: z.array(PastRunHoldingSchema).max(LIMITS.maxHoldings).default([]),
    transactions: z.array(TransactionSchema).max(LIMITS.maxPastRunTransactions).default([]),
    journal: z.array(TransactionSchema).max(LIMITS.maxPastRunJournal).default([]),
    theses: z.array(ThesisSchema).max(LIMITS.maxTheses).default([]),
    snapshots: z.array(PerfSnapshotSchema).max(LIMITS.maxPastRunSnapshots).default([]),
    reports: z.array(WeeklyReportSchema).max(LIMITS.maxPastRunReports).default([]),
  });

  const AppStateSchema = z.object({
    version: z.literal(SCHEMA_VERSION),
    profileName: z.string().trim().max(LIMITS.profileNameMax).default(""),
    onboardedAt: isoDate.nullable().default(null),
    profileSetupAt: isoDate.nullable().default(null),
    profile: ProfileSchema.default({ ...PROFILE_DEFAULTS }),
    cash: z.number().nonnegative().max(LIMITS.maxMoney),
    holdings: z.array(HoldingSchema).max(LIMITS.maxHoldings),
    theses: z.array(ThesisSchema).max(LIMITS.maxTheses),
    transactions: z.array(TransactionSchema).max(LIMITS.maxTransactions),
    /** Dec 23, 2026: lifetime totals and journal entries of activity that rolled off `transactions`. */
    history: LedgerHistorySchema.default({ trimmed: 0, realized: 0, netFlow: 0, journal: [] }),
    watchlist: z.array(symbolField).max(LIMITS.maxWatchlist).default([]),
    alerts: z.array(PriceAlertSchema).max(LIMITS.maxAlerts).default([]),
    orders: z.array(PendingOrderSchema).max(LIMITS.maxOrders).default([]),
    snapshots: z.array(PerfSnapshotSchema).max(LIMITS.maxSnapshots).default([]),
    // v4
    settings: SettingsSchema.default({ ...DEFAULT_SETTINGS }),
    achievements: AchievementsSchema.default({ disciplineMilestone: null }),
    replay: ReplaySessionSchema.nullable().default(null),
    replayHistory: z.array(ReplayResultSchema).max(LIMITS.maxReplayHistory).default([]),
    leagues: z.array(z.string().regex(LEAGUE_CODE_REGEX)).max(LIMITS.maxLeagues).default([]),
    // v5
    reports: z.array(WeeklyReportSchema).max(LIMITS.maxReports).default([]),
    badges: z.array(BadgeSchema).max(LIMITS.maxBadges).default([]),
    dips: z.array(DipWatchSchema).max(LIMITS.maxHoldings).default([]),
    // v7
    /** The starting account size the user chose for the current run (null = an older save that never recorded one). */
    startingSize: z.number().positive().max(LIMITS.maxMoney).nullable().default(null),
    /** Earlier runs, oldest first (kept when the account size was changed). */
    pastRuns: z.array(PastRunSchema).max(LIMITS.maxPastRuns).default([]),
    createdAt: isoDate,
    updatedAt: isoDate,
  });

  return {
    HoldingSchema,
    StressTestSchema,
    ThesisSchema,
    TradePlanSchema,
    TradeReviewSchema,
    TxEditSchema,
    TransactionSchema,
    LedgerHistorySchema,
    ProfileSchema,
    PriceAlertSchema,
    PendingOrderSchema,
    PerfSnapshotSchema,
    ReplayTradeSchema,
    ReplaySessionSchema,
    ReplayResultSchema,
    SettingsSchema,
    AchievementsSchema,
    ReportTradeSchema,
    WeeklyReportSchema,
    BadgeSchema,
    DipWatchSchema,
    PastRunSchema,
    AppStateSchema,
  };
}

/** Every schema type, as built by buildSchemas() (types stay inferred from the schemas). */
export type Schemas = ReturnType<typeof buildSchemas>;

let schemas: Schemas | undefined;

/**
 * The app-state schemas, built on first use and then reused.
 *
 * Building ~25 Zod schemas costs phones measurable script time, and nothing needs them until
 * saved data is parsed. Keeping them behind this memoized getter takes that work off page load.
 */
export function getSchemas(): Schemas {
  if (!schemas) schemas = buildSchemas();
  return schemas;
}

export function getAppStateSchema(): Schemas["AppStateSchema"] {
  return getSchemas().AppStateSchema;
}

/** True once getSchemas() has run (used by a guard test to keep schema creation lazy). */
export function schemasBuilt(): boolean {
  return schemas !== undefined;
}

/**
 * Lazy stand-in for the app-state schema: same parse/safeParse calls, but the schema is only
 * built the first time one of them runs.
 */
export const AppStateSchema = lazyParser(getAppStateSchema);

// Market data (never persisted).
/** "live" = real quote, current; "delayed" = real quote that may lag the market; "demo" = simulated. */
export type QuoteSource = "live" | "delayed" | "demo";

export type Quote = {
  symbol: string;
  price: number;
  changePercent: number;
  previousClose: number;
  source: QuoteSource;
  /** Dollar change vs previous close, when the provider reports it. */
  change?: number;
  /** When the price was set (ISO), for real quotes. */
  asOf?: string;
  /** Which provider supplied a real quote (e.g. "finnhub", "yahoo"). */
  provider?: string;
  error?: string;
};

export type MarketStatus = "open" | "closed" | "demo";

export type MarketSnapshot = {
  status: MarketStatus;
  updatedAt: string;
  quotes: Quote[];
};
