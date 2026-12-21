// Subscription plans: the single source of truth for plan ids, prices and which features each
// plan unlocks. Framework-free (unit-tested; also used by the server-rendered /pricing page).
// The React hook lives in use-plan.ts. The server enforces the AI coach allowance itself
// (worker/src/plans.ts + coach-limits.ts): keep FREE_COACH_PER_DAY in sync with it.

export type PlanId = "free" | "base" | "elite";
export const PLAN_IDS: PlanId[] = ["free", "base", "elite"];
const RANK: Record<PlanId, number> = { free: 0, base: 1, elite: 2 };

export type Plan = {
  id: PlanId;
  name: string;
  /** Monthly price in USD. */
  price: number;
  priceLabel: string;
  tagline: string;
  /** Short bullet list for the pricing cards. */
  highlights: string[];
  popular?: boolean;
};

export const FREE_COACH_PER_DAY = 5;
export const FREE_JOURNAL_LIMIT = 10;

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    price: 0,
    priceLabel: "$0",
    tagline: "Learn the basics with play money.",
    highlights: [
      "Paper trading, portfolio and watchlist",
      "Basic lessons and Legends",
      `AI coach: ${FREE_COACH_PER_DAY} chats a day`,
      `Trade journal: your latest ${FREE_JOURNAL_LIMIT} entries`,
      "Weekly report card summary",
      "Join friends' leagues by invite",
    ],
  },
  base: {
    id: "base",
    name: "Base",
    price: 4.99,
    priceLabel: "$4.99",
    tagline: "Build the habit with a full coaching toolkit.",
    highlights: [
      "Everything in Free",
      "Unlimited AI coach chats",
      "Full trade journal + CSV export",
      "Full weekly report card + history",
      "Pre-trade checklist and post-trade review",
      "Challenges and badges",
    ],
  },
  elite: {
    id: "elite",
    name: "Elite",
    price: 14.99,
    priceLabel: "$14.99",
    tagline: "The deepest coaching and practice tools.",
    popular: true,
    highlights: [
      "Everything in Base",
      "Smarter AI coach with longer, deeper answers",
      "Time Machine: replay real market history",
      "Price alerts and push notifications",
      "Create leagues for friends (they join free)",
      "Advanced analytics: benchmark, risk and stress tests",
      "Elite badge",
    ],
  },
};

export type FeatureId =
  | "coachUnlimited"
  | "journalFull"
  | "csvExport"
  | "reportCardFull"
  | "challenges"
  | "tradeChecklist"
  | "tradeReview"
  | "coachElite"
  | "timeMachine"
  | "priceAlerts"
  | "leagues"
  | "advancedAnalytics"
  | "eliteBadge";

export type Feature = { id: FeatureId; label: string; plan: Exclude<PlanId, "free">; blurb: string };

/** Each gated feature and the lowest plan that includes it. Anything not listed here is free. */
export const FEATURES: Record<FeatureId, Feature> = {
  coachUnlimited: { id: "coachUnlimited", label: "Unlimited AI coach", plan: "base", blurb: `Free includes ${FREE_COACH_PER_DAY} AI coach chats a day. Base removes the daily cap.` },
  journalFull: { id: "journalFull", label: "Full trade journal", plan: "base", blurb: `Free shows your latest ${FREE_JOURNAL_LIMIT} journal entries. Base keeps every plan and review.` },
  csvExport: { id: "csvExport", label: "CSV export", plan: "base", blurb: "Download your trades and holdings for Excel, Numbers or Google Sheets." },
  reportCardFull: { id: "reportCardFull", label: "Full weekly report card", plan: "base", blurb: "Best and worst trade, coach notes, a tip to work on, and every past week." },
  challenges: { id: "challenges", label: "Challenges & badges", plan: "base", blurb: "Weekly goals, streaks and badges that keep the habit going." },
  tradeChecklist: { id: "tradeChecklist", label: "Pre-trade checklist", plan: "base", blurb: "A quick plan before each buy: why, target, exit and risk." },
  tradeReview: { id: "tradeReview", label: "Post-trade review", plan: "base", blurb: "Rate and reflect on each sell so lessons stick." },
  coachElite: { id: "coachElite", label: "Smarter AI coach", plan: "elite", blurb: "A stronger model with longer, deeper answers and priority access." },
  timeMachine: { id: "timeMachine", label: "Time Machine", plan: "elite", blurb: "Replay real market history (the 2008 crisis, the COVID crash, the 2021 run-up) with play money." },
  priceAlerts: { id: "priceAlerts", label: "Price alerts", plan: "elite", blurb: "Get notified when a ticker on your watchlist crosses your price." },
  leagues: {
    id: "leagues",
    label: "Create leagues",
    plan: "elite",
    blurb: "Start private leaderboards with friends, scored on process as well as returns. Friends on any plan join free with your invite.",
  },
  advancedAnalytics: { id: "advancedAnalytics", label: "Advanced analytics", plan: "elite", blurb: "Benchmark comparison against the S&P 500, plus risk and stress tests for your portfolio." },
  eliteBadge: { id: "eliteBadge", label: "Elite badge", plan: "elite", blurb: "Show you're an Elite member." },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as string[]).includes(value);
}

/** The plan carried by a signed-in account (anything unknown or missing is Free). */
export function planFromAccount(account: { plan?: unknown } | null | undefined): PlanId {
  return isPlanId(account?.plan) ? account.plan : "free";
}

export function planAtLeast(plan: PlanId, needed: PlanId): boolean {
  return RANK[plan] >= RANK[needed];
}

export function planAllows(plan: PlanId, feature: FeatureId): boolean {
  return planAtLeast(plan, FEATURES[feature].plan);
}

/** The plan to offer for a locked feature. */
export function requiredPlan(feature: FeatureId): Exclude<PlanId, "free"> {
  return FEATURES[feature].plan;
}

/** How many journal entries the plan shows (null = all). */
export function journalLimit(plan: PlanId): number | null {
  return planAllows(plan, "journalFull") ? null : FREE_JOURNAL_LIMIT;
}

/** Split a newest-first list into what this plan shows and how many are locked. */
export function limitEntries<T>(items: T[], plan: PlanId): { visible: T[]; locked: number } {
  const limit = journalLimit(plan);
  if (limit === null || items.length <= limit) return { visible: items, locked: 0 };
  return { visible: items.slice(0, limit), locked: items.length - limit };
}

/** Comparison table rows for /pricing: true = included, string = the plan's version of it. */
export type CompareCell = boolean | string;
export type CompareRow = { label: string; free: CompareCell; base: CompareCell; elite: CompareCell };

export const COMPARISON: { group: string; rows: CompareRow[] }[] = [
  {
    group: "Practice",
    rows: [
      { label: "Paper trading with play money", free: true, base: true, elite: true },
      { label: "Portfolio, watchlist and markets", free: true, base: true, elite: true },
      { label: "Theses, allocation and Legends lessons", free: true, base: true, elite: true },
      { label: "Discipline Score and insights", free: true, base: true, elite: true },
      { label: "Challenges and badges", free: false, base: true, elite: true },
      { label: "Time Machine (historical replays)", free: false, base: false, elite: true },
      { label: "Leagues with friends", free: "Join by invite", base: "Join by invite", elite: "Create + join" },
    ],
  },
  {
    group: "Coaching",
    rows: [
      { label: "AI coach", free: `${FREE_COACH_PER_DAY} chats / day`, base: "Unlimited", elite: "Unlimited, smarter model" },
      { label: "Answer length", free: "Short", base: "Short", elite: "Longer, deeper" },
      { label: "Built-in coach (works offline)", free: true, base: true, elite: true },
      { label: "Pre-trade checklist and post-trade review", free: false, base: true, elite: true },
    ],
  },
  {
    group: "Tracking",
    rows: [
      { label: "Trade journal", free: `Latest ${FREE_JOURNAL_LIMIT}`, base: "Full history", elite: "Full history" },
      { label: "Weekly report card", free: "Grade summary", base: "Full card + history", elite: "Full card + history" },
      { label: "CSV export", free: false, base: true, elite: true },
      { label: "Price alerts and push notifications", free: false, base: false, elite: true },
      { label: "Advanced analytics (benchmark, risk, stress tests)", free: false, base: false, elite: true },
      { label: "Elite badge", free: false, base: false, elite: true },
    ],
  },
];

export const PRICING_FAQ: { q: string; a: string }[] = [
  { q: "Can I cancel anytime?", a: "Yes. Cancel in Settings → Plan & billing → Manage billing. You keep your plan until the end of the period you paid for, then move back to Free. Your data stays." },
  { q: "Is this real money or a brokerage?", a: "No. Sentia is a practice app: every trade uses play money and nothing is ever bought or sold for real. Your subscription pays for the coaching tools, not for trading." },
  { q: "Is Sentia investment advice?", a: "No. Sentia is for education and practice only and is not investment, financial, tax or legal advice. The coach never tells you what to buy or sell." },
  { q: "How do payments work?", a: "Plans renew monthly in US dollars until you cancel. Payments are handled securely by Stripe; Sentia never sees your full card number." },
  { q: "Is \"unlimited\" really unlimited?", a: "For anyone using Sentia normally, yes. To prevent abuse, AI coach chats on Base and Elite have a daily fair-use limit of 200 per account; the built-in coach keeps working and the count resets every day." },
  { q: "What about the iPhone and Android apps?", a: "In-app purchases aren't available in the store apps yet. If you subscribe on sentiacoach.com, sign in with the same account in the app to use your plan there." },
  { q: "Do my friends need Elite to join my league?", a: "No. Creating a league is part of Elite, but anyone with a free Sentia account can join it with your invite code or link and see its leaderboard. Leagues hold up to 50 members." },
  { q: "Do I need an account?", a: "You can practice as a guest for free. To subscribe, sign in with a confirmed email so your plan follows you to every device." },
];

/** Upgrade call-to-action text for a locked feature. */
export function upgradeLabel(feature: FeatureId): string {
  return `Upgrade to ${PLANS[requiredPlan(feature)].name}`;
}

/** Free plans can write journal entries (plans + reviews) until they have FREE_JOURNAL_LIMIT. */
export function canAddJournalEntry(plan: PlanId, entries: number): boolean {
  const limit = journalLimit(plan);
  return limit === null || entries < limit;
}
