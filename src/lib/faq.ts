// The public FAQ page (/faq, Dec 28, 2026): questions grouped into sections, a small search filter and
// the FAQPage structured data. Pure and framework-free (unit-tested in faq-dec28.test.ts).
//
// Every answer describes what the code does today. When a feature changes, update its answer here
// (prices and plan contents come from plans.ts, so they never drift). Answers may hold links written
// as [label](/path) or [label](mailto:…); faqParts() splits them for the page.
import { FREE_COACH_PER_DAY, FREE_JOURNAL_LIMIT, PLANS } from "./plans";

export type FaqEntry = { id: string; q: string; a: string };
export type FaqSection = { id: string; title: string; items: FaqEntry[] };

/** Where people write to us. support@ is an alias that reaches the same inbox. */
export const FAQ_CONTACT_EMAIL = "christian@sentiacoach.com";
export const FAQ_ALIAS_EMAIL = "support@sentiacoach.com";
export const FAQ_UPDATED = "December 30, 2026";
/** Longest search the FAQ box takes. */
export const FAQ_QUERY_MAX = 120;

const base = PLANS.base;
const elite = PLANS.elite;

export const FAQ_SECTIONS: FaqSection[] = [
  {
    id: "about",
    title: "About Sentia",
    items: [
      {
        id: "what-is-sentia",
        q: "What is Sentia?",
        a: "Sentia is a paper-trading coach. You practice buying and selling US stocks and funds with play money, write down why you're making each trade, and get feedback on your process: a Discipline Score, weekly report cards, a daily check-in and an AI coach.",
      },
      {
        id: "real-money",
        q: "Is this real money? Is Sentia a brokerage?",
        a: "No and no. Every balance and trade in Sentia is simulated. There's nothing to deposit or withdraw, and Sentia can't place real trades for you. It's practice software, not a broker.",
      },
      {
        id: "advice",
        q: "Does Sentia give investment advice?",
        a: "No. Sentia is for learning. It never tells you what to buy or sell, and nothing in it (insights, report cards, coach answers) is financial advice. For real money decisions, talk to a licensed professional. See the [Disclaimer](/disclaimer).",
      },
    ],
  },
  {
    id: "plans",
    title: "Plans, billing & refunds",
    items: [
      {
        id: "is-it-free",
        q: "Is Sentia free?",
        a: `Yes. The Free plan includes paper trading, your portfolio and watchlist, lessons and Legends, ${FREE_COACH_PER_DAY} AI coach chats a day, your latest ${FREE_JOURNAL_LIMIT} journal entries, the weekly report card summary, the daily check-in and joining friends' leagues. You don't need a card to use it.`,
      },
      {
        id: "elite",
        q: "What do Base and Elite cost, and what do I get?",
        a: `Base is ${base.priceLabel}/month: unlimited AI coach chats (fair use), the full trade journal with CSV export, the full weekly report card with history, the pre-trade checklist and post-trade review, and challenges and badges. Elite is ${elite.priceLabel}/month and adds everything in Base plus a smarter AI coach with longer answers, Time Machine (replay real market history), price alerts and push notifications, creating friend leagues, advanced analytics (benchmark, risk and stress tests) and an Elite badge. Prices are in US dollars, plus any tax. Compare them on the [Pricing](/pricing) page.`,
      },
      {
        id: "cancel",
        q: "How do I cancel my subscription?",
        a: "Go to Settings → Plan & billing → Manage billing and choose Cancel plan. That opens Stripe's secure billing portal. You keep your plan until the end of the period you already paid for, then your account moves to Free and your data stays. If you can't reach the portal, email us from your account email. Details are in the [Subscription, Billing & Refund Policy](/subscriptions#cancel).",
      },
      {
        id: "refunds",
        q: "Can I get a refund?",
        a: "Plans renew monthly until you cancel. The [Subscription, Billing & Refund Policy](/subscriptions#refunds) explains when refunds apply, including the 7-day first-purchase goodwill refund and charges made by mistake. The [Terms of Service](/terms) cover the rest. Questions about a charge? Email us.",
      },
    ],
  },
  {
    id: "prices",
    title: "Prices & market hours",
    items: [
      {
        id: "price-source",
        q: "Where do prices come from? Are they delayed?",
        a: "Prices come from market-data providers (Finnhub, with Yahoo Finance as a backup) and refresh about every 15 seconds while Sentia is open. They can be delayed or occasionally wrong, so each price shows its own time, and the price line tells you when prices come from the backup, are delayed or were saved on your device. If the price service can't be reached, Sentia switches to simulated prices labelled Demo. Never use Sentia prices for real trades.",
      },
      {
        id: "market-hours",
        q: "When can my orders fill? What about weekends and holidays?",
        a: "Sentia follows the US regular session: 9:30 AM to 4:00 PM Eastern, Monday to Friday, closed on NYSE holidays and closing at 1:00 PM on early-close days. A market order fills right away at the latest real price, shown with its time, so outside market hours that's the last price (on Demo prices, it fills at the price you type). Limit and stop orders fill only during the regular session, on a current real price.",
      },
      {
        id: "market-explorer",
        q: "How do I find stocks by sector, size or dividend?",
        a: "Open Markets and pick Find stocks to filter a curated list of well-known US stocks and ETFs by sector, industry, size (mega, large, mid or small by market value), dividend, or what they sell (try “chips” or “coffee”). Sectors shows the S&P 500 split by sector (published weights with their date), each sector fund's 1-month, 3-month and year-to-date return, and your paper mix next to the market. Company data comes from Finnhub with its date; “—” means not available. Past performance is not a prediction, and none of it is advice.",
      },
      {
        id: "compare-coach",
        q: "How does Compare Coach work?",
        a: "On Trade, enter a stock and Compare shows it next to 2–3 similar companies: revenue growth, profit margin, P/E, debt/equity, 1-year return and analyst consensus, each with its date (Finnhub). Badges mark the highest value (lowest for P/E and debt), which describes, not judges. Explain with the coach uses only those numbers and counts as one AI coach question; Quiz me asks which company leads on a metric and keeps a streak. For banks and insurers, revenue growth, profit margin and debt/equity show “—” (those figures aren't comparable with other companies), and so does any value that looks off; they're never passed to the coach. If the coach answer falls back to the built-in explanation, it doesn't count as a question. Educational comparison, not investment advice.",
      },
      {
        id: "stock-news",
        q: "Where do the stock headlines come from?",
        a: "Home shows “Your stocks in the news”: the newest headlines about the stocks you hold or watch (or a short “Market today” list if you have none yet). Trade shows the latest 3 for the stock you pick, and Compare has them for each company. You see the headline, the publisher, when it came out and a short summary; tap to read it on the publisher's site in a new tab. Headlines come from Finnhub and publishers, refresh about every 15 minutes, and are not investment advice.",
      },
      {
        id: "news-check",
        q: "Why does Sentia ask if a trade is my plan or the news?",
        a: "If you trade a stock within an hour of news about it (a headline you opened, or one newer than your last trade in it), Sentia asks “Is this your plan, or the news?” first. “It's my plan” carries on in one tap and “Let me think” just closes it, so it never blocks a trade. Your answers show under News-driven trades in Insights. Turn it off with “Don't ask again” or in Settings → News check before trades.",
      },
    ],
  },
  {
    id: "trading",
    title: "Trading",
    items: [
      {
        id: "order-types",
        q: "What's the difference between market, limit and stop orders?",
        a: "A market order buys or sells now at the market price (if you type a price, it works as your limit: a buy won't fill above it, a sell won't fill below it). A limit order waits for a better price: a buy limit fills at your price or lower, a sell limit at your price or higher. A stop order waits for the price to move through your level: a sell stop triggers at your price or lower (handy as a stop-loss), a buy stop at your price or higher. Open orders stay open until they fill or you cancel them, and you can edit their size, price and type. Cash and shares are checked again when an order fills. Orders are checked while Sentia is open.",
      },
      {
        id: "dollar-buys",
        q: "Can I buy a dollar amount instead of a number of shares?",
        a: "Yes. On the Trade form, switch Order by from Shares to $ Amount and type how much you want to spend (or, on a sell, how much you want to sell). Sentia shows how many shares that is at the current price, or at your limit or stop price for those orders. Sentia trades whole shares here, so the amount is rounded down to whole shares and the rest stays in cash (the leftover is shown). Realistic mode costs are included, so a buy never costs more than the amount you typed. It works with Market, Limit and Stop orders and with Add to basket (the basket line keeps the share count).",
      },
      {
        id: "max-button",
        q: "What does the Max button do?",
        a: "On a buy, Max fills in the most whole shares your cash pays for at the price the order would use, with Realistic mode costs included. On a sell, Max fills in every share you hold. Open orders don't hold back cash or shares in Sentia (they're checked again when they fill), so they don't lower Max. The Trade form also has Size it by risk: enter how much of your account to risk and your stop price, and Use this size fills in the share count (never more than your cash pays for).",
      },
      {
        id: "watchlist-trading",
        q: "Can I trade straight from my watchlist?",
        a: "Yes. Every ticker on the Watchlist has a Buy button, plus a Sell button when you hold it. It opens the Trade page with the ticker and side filled in and the cursor in the quantity box. On a phone or tablet you can also pull down from the top of Home, Portfolio, Trade or Watchlist to refresh prices.",
      },
      {
        id: "realistic-mode",
        q: "What is Realistic mode?",
        a: "Realistic mode makes practice feel more like a real account. Market orders fill 0.05% worse than the quote (a buy pays a little more, a sale gets a little less), and you can also add a commission per trade. It's on for new accounts with a $0 commission. Change the slippage (0–1%) or the commission ($0–$10) in Settings → Realistic mode. Limit and stop orders pay only the commission. Trades you made before a change keep their original numbers.",
      },
      {
        id: "realistic-off",
        q: "How do I turn Realistic mode off?",
        a: "Open Settings → Realistic mode and switch it off. Only new trades are affected. While you're in a friend league, Realistic mode is paused (no costs are applied) and the switch is locked, so everyone in the league trades on the same terms. Leave your leagues to change it.",
      },
      {
        id: "edit-trades",
        q: "Can I edit a trade after it filled?",
        a: "Yes, if you entered something by mistake. On the Trade page, open Activity and tap Edit on a filled buy or sell to change its shares or fill price (not its date). The price has to be inside that day's low–high range for the stock; when that range isn't available, within 20% of the original price. A trade can be edited up to 10 times, and Sentia keeps the original values. Cash, positions, your Discipline Score and that week's report card update to match. Trades can't be edited while you're in a friend league, and the sample starter positions can't be edited.",
      },
      {
        id: "basket",
        q: "Can I place several trades at once?",
        a: "Yes, with the basket. On the Trade page, fill in a trade and tap Add to basket instead of Buy or Sell (for example 5 GOOGL, then 10 MSFT). You can line up to 10 trades, change their share counts or remove them, and see the estimated total of the buys and sells and the cash you'd have left (including Realistic mode costs). When you're done adding, the form clears and its main button turns into Review basket (or tap Review & place all in the basket, or the Basket · Review chip at the bottom of a phone screen); check the list, then Place. Typing a new quantity turns the main button back into Buy or Sell. Sells go first and then buys, so money from market sells can pay for the buys. If the buys cost more than your cash, nothing is placed. Each trade is checked and filled exactly like a single order: if one fails (for example the price moved and there isn't enough cash), the others still go through and the failed one stays in the basket. Buys still ask the pre-trade checklist questions when it's on. To reuse a basket, tap Save basket and give it a name: you can keep up to 5 saved baskets of up to 10 trades each, then Load one later (replace what's in the basket or add to it) or Delete it. Loaded trades keep their share counts, and market trades use the live price when you place them. When you're signed in, your basket and saved baskets sync to your account, so they're the same on every device (the most recent change wins); without an account they stay on this device. If you had a basket before signing in, it moves into your account's basket.",
      },
    ],
  },
  {
    id: "account-size",
    title: "Account size & runs",
    items: [
      {
        id: "account-size",
        q: "How much play money do I start with? Can I change it?",
        a: "You pick a starting size when you set up, from $1,000 to $1,000,000 in whole dollars ($50,000 if you don't choose). To change it later, go to Settings → Account size → Change account size. That starts a new run with the new amount and saves your current run under Past runs (up to 5 are kept). Returns and league standings are measured in percent, so they compare fairly at any size.",
      },
      {
        id: "compare-runs",
        q: "How do I compare my past runs?",
        a: "In Settings → Account size, tap Compare runs under Past runs. You'll see each run side by side: starting size, ending value, return, number of trades, win rate, best and worst trade, and dates.",
      },
      {
        id: "reset",
        q: "What does Reset workspace do?",
        a: "Settings → Reset workspace returns you to the starting demo portfolio: about 35% in three sample index funds (20% VTI, 8% VXUS, 7% BND, bought as whole shares) and the rest in cash, so no starter position is over the 20% sizing guide. Accounts that started with the older 25% VTI sample were trimmed to 20% once (a \"Starter rebalance (20% guide)\" entry that doesn't count as a trade) if VTI was untouched and the account wasn't in a league; otherwise Sentia shows a Trim to 20% card instead and sells nothing. The current run is cleared, not saved as a past run, and this can't be undone (your past runs are kept). If you want to keep your current run, use Change account size instead.",
      },
    ],
  },
  {
    id: "progress",
    title: "Report cards, check-ins & reminders",
    items: [
      {
        id: "discipline-score",
        q: "How is the Discipline Score worked out?",
        a: "The Discipline Score (0–100) grades your process, not your profit. It has five parts worth 20 points each: Thesis coverage (the share of your invested $ in holdings with a written thesis), Position sizing (each position over 20% of your total portfolio, cash included, costs points; at 40% or more it costs all 20), Diversification (how evenly your money is spread across holdings and sectors by value; broad index funds count extra), Biases avoided (bias flags in your last 30 days of trades) and Alerts & stops (the share of your invested $ with a price alert, a stop order or a stress-test exit). Bigger positions count for more, so a thesis on a $5,000 position helps more than one on a $200 position. Everything uses live market value, so the score moves with the market because position weights change: if one stock rallies to more than 20% of your portfolio, Position sizing drops. Gains and losses themselves never add or take away points. On Insights, tap the score or By stock to see every holding: its weight, whether it has a thesis, an alert or stop, a size within the guide and any bias flags, the points it costs and a one-tap fix (Write thesis, Set alert, Set stop). The card also shows today's change (for example Today: 60 → 57) with the main reason and a 30-day line; one score is saved per market day, for up to 90 days, with your account. While you type a trade, and in basket Review, Sentia shows how the trade would change your score and how to keep it. If a buy costs more than your cash (after the earlier trades in a basket), it shows \"Not enough cash — max N shares\" instead, with a Use max button that applies the same size as Max. Leagues and the weekly recap use this same score.",
      },
      {
        id: "score-goal",
        q: "Can I set a Discipline Score goal?",
        a: "Yes. On the Discipline Score card (Home or Insights), tap Set a score goal and pick a target from 50 to 100 (80 is suggested). The card then shows how many market days in a row your saved daily score was at or above it. Weekends and market holidays never break the streak; today counts once your score reaches the goal, and a day below it, or a market day with no saved score because Sentia wasn't opened, starts it over. Each weekly report card shows that week's score trend (start → end, low and high) and on how many days you met the goal. The goal syncs with your account. To turn it off, tap Edit, then Turn off; with no goal set, nothing is tracked.",
      },
      {
        id: "report-card",
        q: "How do weekly report cards work?",
        a: `Each Monday, the week that just ended gets a report card: a grade, your return compared with the S&P 500, discipline notes and a tip to work on. Free shows the summary; Base and Elite show the full card (best and worst trade, coach notes) and every past week. It also shows your Discipline Score that week (start → end, with the low and high) and, if you set a score goal, on how many market days you met it. If you edit a trade from that week, its card is updated and marked "Updated after trade edit".`,
      },
      {
        id: "recap-email",
        q: "What is the weekly recap email?",
        a: "An optional short email on Saturday mornings with your paper-trading week: trades, portfolio value, your week compared with the S&P 500, your Discipline Score change and one coaching tip. It's off until you turn on Weekly recap email in Settings, and it needs a signed-in account with a confirmed email. Every recap has a one-click unsubscribe link.",
      },
      {
        id: "check-in",
        q: "What is the daily check-in and plan streak?",
        a: `After each market day, Home asks one question: "Did today's trades follow your plan?" Answer yes or no and add a note if you like (you can change your answer the same day). Days with no trades count too: sitting out can be the plan. Your plan streak is the number of market days in a row you checked in and said yes. Weekends and market holidays never break it; a missed market day or a "no" starts it over.`,
      },
      {
        id: "reminder",
        q: "Can Sentia remind me to check in?",
        a: "Yes. On Home, the Daily check-in card has a Remind me switch: turn it on and you get a notification on weekdays at 4:30 PM Eastern (tap Change to pick a time up to 9 PM). The same switch is in Settings → Notifications → Daily check-in reminder. It's off by default, works on each device separately, skips weekends and market holidays and needs you to be signed in and to allow notifications. On iPhone and iPad, add Sentia to your Home Screen (Share → Add to Home Screen) and open it from there first; until then the card says so instead of showing the switch. If you blocked notifications, allow them again in your browser or phone settings (on iPhone: Settings → Notifications → Sentia).",
      },
      {
        id: "notifications",
        q: "What notifications and emails can Sentia send me?",
        a: "Everything is in Settings → Notifications, and all of it is off until you turn it on: the Daily check-in reminder (a phone or browser notification after the close on market days, any signed-in plan), Price alerts & order fills (notifications on this device when an alert triggers or an order fills; Background alerts lets the server send them while the app is closed) and the Weekly recap email (Saturday mornings, needs a confirmed email). Reminders and alerts are set per device; the email follows your account. Sign-in codes and account emails are sent when needed and aren't optional.",
      },
    ],
  },
  {
    id: "leagues",
    title: "Leagues",
    items: [
      {
        id: "leagues",
        q: "What are Leagues, and what do they cost?",
        a: "Leagues are private leaderboards with friends. Joining is free on any plan: open Leagues while signed in and enter a friend's six-character code, or use their invite link. Creating a league needs Elite. A league holds up to 50 members. There are no prizes and no real money.",
      },
      {
        id: "league-scoring",
        q: "How are leagues scored, and what do friends see?",
        a: "Leagues rank by Discipline Score first (a 0–100 process score for documented reasons, sensible position sizes, diversification, avoiding common biases and using risk tools), then by 30-day return. Each member's Discipline Score is shown next to their return, as of their last update; tap Sort: Return to rank by 30-day return instead (that only changes your view). Members only see your display name, Discipline Score and 30-day return, never your holdings or trades. While you're in a league, Realistic mode is paused and filled trades can't be edited, so standings stay fair.",
      },
    ],
  },
  {
    id: "coach",
    title: "AI coach",
    items: [
      {
        id: "ai-coach",
        q: "What is the AI coach (Ask Sentia)?",
        a: "Ask Sentia explains investing ideas and reviews your practice process using your own paper-account numbers. To write an answer, your question and a short summary of your practice portfolio are sent to an AI provider (OpenAI). It's educational only and it can be wrong. Elite uses a smarter model with longer, deeper answers.",
      },
      {
        id: "coach-limits",
        q: "Is there a daily limit on AI coach chats?",
        a: `Free accounts get ${FREE_COACH_PER_DAY} AI coach chats a day. Without an account, guests share an allowance per network. Base and Elite are unlimited within a fair-use daily ceiling. Counts reset at midnight UTC (7 PM Eastern in winter, 8 PM in summer). On very busy days the free AI coach may rest until the next day. The built-in coach keeps working either way.`,
      },
    ],
  },
  {
    id: "accounts",
    title: "Accounts, sign-in & devices",
    items: [
      {
        id: "guest-vs-account",
        q: "Do I need an account? Will my progress sync across devices?",
        a: "You can use Sentia without an account; your progress then stays on that device only. A free account saves your practice portfolio automatically a moment after each change, so it follows you to other devices and survives clearing your browser. When you create an account, the practice you did as a guest on that device moves into it. If two devices change things at the same time, Sentia keeps the newer copy and saves the other as a backup you can restore in Settings.",
      },
      {
        id: "sign-in-options",
        q: "How can I sign in?",
        a: "With your email and a password. On the website, Continue with Google or Continue with Apple also work when those buttons are shown. After you sign in, Sentia offers to add a passkey so next time you can use Face ID, Touch ID, a fingerprint or Windows Hello (your face or fingerprint never leaves your device). “Not now” asks again in 30 days on that device. Manage passkeys, 2-step sign-in and signed-in devices in Settings → Security. Forgot your password? Tap Forgot password on the sign-in screen.",
      },
      {
        id: "two-step",
        q: "How do I turn on 2-step sign-in, and what are recovery codes?",
        a: "In Settings → Security, turn on 2-step sign-in and confirm your password. After that, signing in with your password also needs a 6-digit code we email you (it expires in 10 minutes; 5 tries). Tick “Trust this device for 30 days” to skip the code on that browser. Passkey sign-ins skip the code, because a passkey already checks two things (your device plus your face, fingerprint or PIN). You also get 10 one-time recovery codes, shown once: save them somewhere safe and use one if the email doesn't arrive. Making new codes or turning 2-step off needs your password.",
      },
      {
        id: "sign-in-alerts",
        q: "What is the “New sign-in to Sentia” email? How do I see or sign out my devices?",
        a: "When your account signs in on a device or browser it hasn't used before, we email you the device type (like “Safari on iPhone”), an approximate place from the network (city and country only, and often off with VPNs or mobile data) and the time. If it was you, there's nothing to do. If not, tap “Wasn't you? Secure your account”: it signs you out everywhere and emails you a link to choose a new password. Settings → Security lists your signed-in devices with Sign out for each, plus “Sign out everywhere else”, and has the switch to turn these emails off (on by default).",
      },
      {
        id: "no-code",
        q: "I didn't get my verification code. What now?",
        a: `Check your spam or Junk folder first. The code expires 30 minutes after it was sent; tap Resend to get a new one (once a minute, up to 5 times a day). To make sure future codes and recaps reach your inbox, add no-reply@sentiacoach.com to your contacts or safe senders. Still nothing? Email [${FAQ_CONTACT_EMAIL}](mailto:${FAQ_CONTACT_EMAIL}).`,
      },
    ],
  },
  {
    id: "privacy",
    title: "Privacy & your data",
    items: [
      {
        id: "data-collected",
        q: "What data does Sentia keep?",
        a: "Very little. Without an account, your data stays on your device. With an account, Sentia stores your email, a hashed password (or your Google or Apple ID), passkey public keys, your practice portfolio and your coach chat. If you subscribe, Stripe handles the payment and Sentia never sees your card number. Sentia doesn't sell your data or show tracking ads. Read the [Privacy Policy](/privacy).",
      },
      {
        id: "usage-counts",
        q: "Does Sentia track me?",
        a: "Usage counts are off unless you allow them (in the first-run notice or Settings → Share anonymous usage counts). When on, they only add to anonymous daily totals, such as which pages are opened: no cookies, no IDs, no portfolio data and nothing you type. If your browser sends Do Not Track or Global Privacy Control, nothing is sent at all. See section 7 of the [Privacy Policy](/privacy).",
      },
      {
        id: "delete-account",
        q: "How do I delete my account and data?",
        a: "Go to Settings → Delete my data. If you're signed in, this permanently deletes your account and everything Sentia saved for it, plus the data on that device. Export a backup first if you want a copy. Deleting your account also cancels a paid plan. The [Delete your data](/delete-account) page explains what's removed and what to do if you can't open the app.",
      },
    ],
  },
  {
    id: "contact",
    title: "Contact",
    items: [
      {
        id: "contact",
        q: "How do I contact Sentia?",
        a: `Email [${FAQ_CONTACT_EMAIL}](mailto:${FAQ_CONTACT_EMAIL}) (${FAQ_ALIAS_EMAIL} reaches the same inbox). You can also tap Feedback in the app menu to report a bug or share an idea, or visit [Help & support](/support). We'll never ask for your password or a verification code.`,
      },
    ],
  },
];

/** Every question, in page order. */
export function allFaqEntries(sections: FaqSection[] = FAQ_SECTIONS): FaqEntry[] {
  return sections.flatMap((s) => s.items);
}

export type FaqPart = { text: string; href?: string };

/** Split an answer into plain text and links. Only site paths ("/…", "#…") and mailto: links are allowed. */
export function faqParts(answer: string): FaqPart[] {
  const parts: FaqPart[] = [];
  let rest = answer;
  while (rest.length) {
    const open = rest.indexOf("[");
    const mid = open >= 0 ? rest.indexOf("](", open) : -1;
    const close = mid >= 0 ? rest.indexOf(")", mid) : -1;
    if (open < 0 || mid < 0 || close < 0) {
      parts.push({ text: rest });
      break;
    }
    const label = rest.slice(open + 1, mid);
    const href = rest.slice(mid + 2, close);
    const safe = (href.startsWith("/") && !href.startsWith("//")) || href.startsWith("#") || href.startsWith("mailto:");
    if (open > 0) parts.push({ text: rest.slice(0, open) });
    parts.push(safe && label && !label.includes("[") ? { text: label, href } : { text: rest.slice(open, close + 1) });
    rest = rest.slice(close + 1);
  }
  return parts;
}

/** The answer as plain text (links reduced to their labels), for search and structured data. */
export function faqPlainText(answer: string): string {
  return faqParts(answer)
    .map((p) => p.text)
    .join("");
}

function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9%$.]+/g, " ")
    .trim();
}

/**
 * Sections with only the questions that match every word of the query (in the question, the answer or
 * the section title). An empty query returns everything; sections left empty are dropped.
 */
export function filterFaq(query: string, sections: FaqSection[] = FAQ_SECTIONS): FaqSection[] {
  const words = norm(query.slice(0, FAQ_QUERY_MAX)).split(" ").filter(Boolean);
  if (!words.length) return sections;
  return sections
    .map((s) => ({
      ...s,
      items: s.items.filter((item) => {
        const hay = ` ${norm(`${s.title} ${item.q} ${faqPlainText(item.a)}`)} `;
        return words.every((w) => hay.includes(w));
      }),
    }))
    .filter((s) => s.items.length > 0);
}

/** schema.org FAQPage data for search engines. */
export function faqJsonLd(sections: FaqSection[] = FAQ_SECTIONS): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: allFaqEntries(sections).map((e) => ({
      "@type": "Question",
      name: e.q,
      acceptedAnswer: { "@type": "Answer", text: faqPlainText(e.a) },
    })),
  };
}

/** JSON for an inline <script type="application/ld+json">: "<" is escaped so the text can't close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}
