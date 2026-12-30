// The one list of data limits (Dec 23, 2026, assessment finding F29), compiled into both the app
// (src/lib/validation.ts re-exports it; the forms, the saved-data schema and the sync code read it)
// and the Worker (quotes, alerts, trade log, leagues, coach, feedback, account saves). Before this,
// the same numbers were typed in several places, so raising one (say, alerts per account) could
// silently break a service that still used the old number. Change a limit here and both sides move.
//
// Pure constants, no imports: both builds compile this file as-is.

/** Tickers a saved account may hold (letters, dots and dashes, up to 12; case-insensitive). */
export const SYMBOL_REGEX = /^[A-Za-z][A-Za-z.\-]{0,11}$/;

/**
 * Tickers the price service can quote: 1–6 letters/digits plus an optional share-class suffix
 * (BRK.B, BF-B). New trades, alerts and watchlist entries must use one of these, so nothing the
 * app accepts is something the Worker would reject (F13, F29). Uppercase input.
 */
export const QUOTABLE_SYMBOL_RE = /^[A-Z][A-Z0-9]{0,5}([.-][A-Z]{1,2})?$/;

/** Ticker search box (symbol or company name): what the Worker's /search accepts. */
export const SEARCH_QUERY_RE = /^[A-Za-z0-9 .&'-]{1,30}$/;

/** Friend league codes: 6 characters without look-alikes (no I, O, 0, 1). */
export const LEAGUE_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

/** Largest account save (UTF-8 bytes of the request body, decompressed), checked by both the app and the Worker. */
export const SYNC_MAX_BYTES = 1_000_000;

/** Largest order-basket record kept with an account (the current basket plus its saved baskets; Dec 28, 2026). */
export const BASKET_MAX_BYTES = 64_000;

export const LIMITS = {
  // ---- text fields (characters) ----
  symbolMax: 12,
  searchQueryMax: 30,
  nameMax: 80,
  titleMax: 100,
  noteMax: 500,
  /** A trade's note (activity list). */
  txNoteMax: 200,
  rationaleMax: 4000,
  risksMax: 2000,
  /** A trade plan's "why" and "exit" lines, and a stress test's exit condition. */
  planTextMax: 300,
  /** A post-trade review's lesson. */
  reviewLessonMax: 500,
  /** Profile / display name in the app. */
  profileNameMax: 40,
  /** Name shown on a friend league's leaderboard. */
  leagueDisplayNameMax: 30,
  leagueNameMax: 40,
  leagueCodeLength: 6,
  /** Questions to the AI coach (Worker /coach). */
  coachQuestionMax: 300,
  /** Questions to the support chat (Worker /support/chat). */
  supportQuestionMax: 400,
  /** Feedback and survey messages (Worker /feedback). */
  feedbackMax: 2000,
  /** Reason text on a closed order. */
  orderReasonMax: 200,
  /** The coaching tip on a weekly report. */
  reportTipMax: 900,
  /** Sign-in: email address, password length, and the name on the account. */
  emailMax: 254,
  passwordMin: 8,
  passwordMax: 128,
  accountNameMax: 60,
  /** Passkey names (Settings → Security rename). */
  passkeyNameMax: 40,
  /** Recovery code as typed (8 characters + one dash). */
  recoveryCodeMax: 9,
  /** The custom starting-size box ("$1,000,000.00"). */
  accountSizeInputMax: 14,
  // ---- numbers ----
  maxShares: 1_000_000_000,
  maxMoney: 1_000_000_000,
  maxPrice: 1_000_000,
  // ---- list sizes ----
  maxHoldings: 200,
  maxGoals: 50,
  maxTheses: 100,
  maxCheckIns: 365,
  /** Activity entries kept in the account's list (older ones roll into `history`). */
  maxTransactions: 1000,
  maxJournal: 1000,
  maxWatchlist: 50,
  /** Active price alerts per account; the Worker's background checks keep every one (F56). */
  maxAlerts: 100,
  maxOrders: 200,
  maxSnapshots: 500,
  maxReplayTrades: 500,
  maxReplayHistory: 20,
  /** Friend leagues one account can be in. */
  maxLeagues: 10,
  maxReports: 52,
  maxBadges: 200,
  // ---- order basket (Dec 28, 2026) ----
  /** Trades in the basket, and in each saved basket. */
  basketMaxLines: 10,
  /** Named baskets one account (or one signed-out device) can keep. */
  savedBasketsMax: 5,
  /** A saved basket's name. */
  basketNameMax: 40,
  // ---- starting account size (Dec 25, 2026) ----
  /** Smallest and largest starting account size a user can pick (whole dollars). */
  minStartingSize: 1_000,
  maxStartingSize: 1_000_000,
  /** Earlier runs kept after "Change account size" (oldest dropped past this). */
  maxPastRuns: 5,
  /** What one archived run keeps: its newest activity entries, journal entries, performance points and report cards. */
  maxPastRunTransactions: 500,
  maxPastRunJournal: 300,
  maxPastRunSnapshots: 120,
  maxPastRunReports: 12,
  // ---- editing filled trades (Dec 25, 2026) ----
  /** Edits kept on one trade (each keeps the values it replaced). */
  maxTxEdits: 10,
  /** Without that day's low–high, an edited fill price stays within this share of the original (0.2 = ±20%). */
  tradeEditBand: 0.2,
  // ---- realistic mode (Dec 25, 2026; on by default for NEW accounts only, since Dec 25 evening) ----
  /**
   * Commission per trade in dollars for every account ($0: only market-order slippage), new or upgraded.
   * The $1 it first shipped with is rewritten to $0 on load while realistic mode is off (see
   * LEGACY_COMMISSION in src/lib/storage.ts).
   */
  commissionDefault: 0,
  commissionMax: 10,
  /** Slippage on market orders, in percent of the price (0.05 = 0.05% worse fill): default and maximum. */
  slippageDefaultPct: 0.05,
  slippageMaxPct: 1,
  /**
   * Symbols the app asks the price service for in one refresh (split into Worker-sized batches): 12
   * requests of 25, under the price service's 60 requests a minute per visitor at one refresh every
   * 15 s. Room for the benchmark, every holding (200) and a full watchlist or screen list (F14).
   */
  maxLiveSymbols: 300,
  /** Symbols per /quote request. */
  quoteBatchMax: 25,
} as const;

export type Limits = typeof LIMITS;
