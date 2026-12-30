"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Calculator, ChevronDown, Clock3, Lightbulb, NotebookPen, Pencil, Ruler, Share2, ShoppingBasket, X } from "lucide-react";
import { previewTradeBiases } from "@/lib/biases";
import { MOOD_INFO } from "@/lib/moods";
import { MOODS, type Mood } from "@/lib/types";
import { formatCurrency, formatDate, formatNumber, formatRelativeDay, formatPercent, inSentence } from "@/lib/format";
import { track } from "@/lib/analytics";
import { playTradeFx } from "@/lib/trade-fx";
import { TRADE_SIDE_EVENT } from "@/lib/shortcuts";
import { formatAsOfET, noLivePriceMessage } from "@/lib/live-quotes";
import { demoQuote, nameForSymbol, priceSourceOf } from "@/lib/market";
import { resolveMarketFill } from "@/lib/market-fill";
import { isOrderEditNote, orderCondition, orderLabel } from "@/lib/orders";
import { originalSummary, tradeEditBlock } from "@/lib/trade-edit";
import { ACTIVITY_FIRST_PAGE, activityPage } from "@/lib/activity-page";
import { costsHint, costsLine, realisticCosts, realisticPaused, slippedPrice } from "@/lib/realistic";
import { quoteMap, round2 } from "@/lib/portfolio";
import { useApp, useQuoteWatch } from "@/lib/store";
import { isStarterTx } from "@/lib/storage";
import { isTradableSymbol, isValidSymbol, normalizeSymbol, parseAmount } from "@/lib/validation";
import type { PendingOrder, TradePlan } from "@/lib/types";
import { EmptyState, Loading, Panel, QuoteBadge, StarButton } from "./ui";
import { SymbolSearch } from "./symbol-search";
import { SYMBOL_DIRECTORY } from "@/lib/symbols";
import type { ChecklistDraft } from "./trade-journal-dialogs";
import { usePageSettled } from "@/lib/after-idle";
import { usePlan } from "@/lib/use-plan";
import { LockTag } from "./plan-gate";
import { RealisticTip } from "./realistic-tip";
import { addLine, BASKET_MAX_LINES, basketLineStamp, basketTotals, cashPrecheck, estimateLine, placeBasket, remainingAfter, type BasketLine, type LineOutcome, type LineResult } from "@/lib/basket";
import { useBasket } from "@/lib/use-basket";
import { BasketDock, BasketPanel, BasketReviewDialog } from "./order-basket";
import { addAnotherHint, addedNotice, canAddToBasket, ticketCta } from "@/lib/ticket-cta";
import { DisciplinePreviewLine } from "./discipline-preview-line";
import { knownNews, lastTradeAt, markNudgeAnswered, newsNudgeFor, nudgeAnswered, viewedNews, type NudgeHit } from "@/lib/news";
import { NewsNudgeDialog, type NewsNudgeChoice } from "./news-nudge";
import { fillPrice, maxShares, sharesForDollars, sizerFill } from "@/lib/order-size";
import { SymTitle } from "./sym-name";
import { companyName } from "@/lib/company-names";

// Parts of the trade screen nobody needs for its first paint load right after it: the position
// sizer (collapsed until opened), the share-card button on closed trades, and the checklist /
// review dialogs. Each placeholder draws exactly what the closed part looks like, so nothing moves.
const PositionSizer = dynamic(() => import("./position-sizer").then((m) => m.PositionSizer), {
  ssr: false,
  loading: () => (
    <div className="panel stack gap-md sizer">
      <button type="button" className="sizer-toggle row between" aria-expanded={false} disabled>
        <span className="row gap-sm">
          <Calculator size={18} /> <strong>Position sizer</strong>
        </span>
        <span className="row gap-sm small muted">
          How many shares?
          <ChevronDown size={16} />
        </span>
      </button>
    </div>
  ),
});
const ShareTradeButton = dynamic(() => import("./share-card").then((m) => m.ShareTradeButton), {
  ssr: false,
  loading: () => (
    <button type="button" className="btn btn-sm btn-icon" disabled aria-label="Share card" title="Share card">
      <Share2 size={14} />
    </button>
  ),
});
const PreTradeChecklist = dynamic(() => import("./trade-journal-dialogs").then((m) => m.PreTradeChecklist), { ssr: false });
// "Size it" inside the form (Dec 28, 2026): only its closed link draws at first paint.
const SizeIt = dynamic(() => import("./position-sizer").then((m) => m.SizeIt), {
  ssr: false,
  loading: () => (
    <div className="size-it">
      <button type="button" className="size-it-toggle link-btn small" aria-expanded={false} disabled>
        <Ruler size={14} /> Size it by risk
        <ChevronDown size={14} />
      </button>
    </div>
  ),
});
const TradeReviewDialog = dynamic(() => import("./trade-journal-dialogs").then((m) => m.TradeReviewDialog), { ssr: false });
const TradeEditDialog = dynamic(() => import("./trade-edit-dialog").then((m) => m.TradeEditDialog), { ssr: false });
const EditOrderDialog = dynamic(() => import("./order-edit-dialog").then((m) => m.EditOrderDialog), { ssr: false });
// Dec 29, 2026: stock filters + Compare Coach load on demand (not part of the first Trade paint).
const BrowseStocksDialog = dynamic(() => import("./browse-stocks-dialog").then((m) => m.BrowseStocksDialog), { ssr: false });
const CompareCoach = dynamic(() => import("./compare-coach").then((m) => m.CompareCoach), { ssr: false });
const TradeNews = dynamic(() => import("./stock-news").then((m) => m.TradeNews), { ssr: false });

type Mode = "buy" | "sell";
/** Quantity entry (Dec 28, 2026): a share count, or a dollar amount turned into whole shares. */
type SizeBy = "shares" | "dollars";
type OrderKind = "market" | "limit" | "stop";

const ORDER_KINDS: { key: OrderKind; label: string }[] = [
  { key: "market", label: "Market" },
  { key: "limit", label: "Limit" },
  { key: "stop", label: "Stop" },
];

/**
 * Short explanation of what the selected order does. Returned as separate short
 * lines (rendered as their own spans) so no single text block outgrows the
 * prerendered page title as the phone's largest paint.
 */
function orderHelp(mode: Mode, kind: OrderKind, live: boolean): string | string[] {
  if (kind === "market") {
    if (live) {
      return mode === "buy"
        ? ["Buys now at the real market price (play money).", "Price box optional: set a limit and it won't fill above it."]
        : ["Sells now at the real market price (play money).", "Price box optional: set a limit and it won't fill below it."];
    }
    return mode === "buy" ? "Buys now at the price you enter (prices are simulated)." : "Sells now at the price you enter (prices are simulated).";
  }
  if (kind === "limit") {
    return mode === "buy"
      ? "Buy limit: waits, then buys once the price falls to your limit or lower."
      : "Sell limit: waits, then sells once the price rises to your limit or higher.";
  }
  return mode === "buy"
    ? "Buy stop: waits, then buys once the price rises to your stop or higher (e.g. to catch a breakout)."
    : "Sell stop: waits, then sells once the price falls to your stop or lower (a stop-loss).";
}

/** How long an inline "order placed / review saved" confirmation stays up. */
const NOTICE_MS = 6000;

export function TradeView() {
  const { ready, state, quotes, market, actions, summary, storageScope } = useApp();
  const { can } = usePlan();
  const searchParams = useSearchParams();
  // The checklist / review dialogs load once the page has settled (or the moment one is needed).
  const settled = usePageSettled();
  const initialSymbol = searchParams.get("symbol") ?? "";

  const [mode, setMode] = useState<Mode>(searchParams.get("side") === "sell" ? "sell" : "buy");
  const [notice, setNotice] = useState("");
  // Keyboard shortcuts: B / S switch sides here, "/" (from another page) lands focused on the search.
  useEffect(() => {
    const onSide = (e: Event) => {
      const side = (e as CustomEvent<string>).detail;
      if (side !== "buy" && side !== "sell") return;
      setMode(side);
      setNotice("");
      document.getElementById("symbol")?.focus();
    };
    window.addEventListener(TRADE_SIDE_EVENT, onSide);
    return () => window.removeEventListener(TRADE_SIDE_EVENT, onSide);
  }, []);
  const focusParam = searchParams.get("focus") ?? searchParams.get("side");
  useEffect(() => {
    if (!focusParam || !ready) return;
    // From a Watchlist Buy / Sell button (?focus=shares) the ticker is already filled: go to the quantity.
    const target = focusParam === "shares" ? "shares" : "symbol";
    const t = window.setTimeout(() => document.getElementById(target)?.focus(), 50);
    return () => window.clearTimeout(t);
  }, [focusParam, ready]);
  const [kind, setKind] = useState<OrderKind>("market");
  const [symbol, setSymbol] = useState(initialSymbol.toUpperCase());
  // Dec 29, 2026: ?shares=N (the Trim VTI card) fills in a whole positive share count.
  const [shares, setShares] = useState(() => {
    const n = searchParams.get("shares") ?? "";
    return /^\d{1,9}$/.test(n) && Number(n) > 0 ? n : "";
  });
  const [sizeBy, setSizeBy] = useState<SizeBy>("shares");
  const [dollars, setDollars] = useState("");
  const [price, setPrice] = useState("");
  const [error, setError] = useState("");
  // Inline confirmations are transient: they fade after a few seconds so a stale one never sits beside a new order.
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [notice]);
  const [mood, setMood] = useState<Mood | undefined>(undefined);
  // v5: pre-trade checklist (before a market buy) and post-trade review (after a sell).
  const [checklist, setChecklist] = useState<
    (ChecklistDraft & { meta: { mood?: Mood; dayChange?: number }; at: string; orderType?: "limit" | "stop"; toBasket?: BasketLine }) | null
  >(null);
  const [sizerPlan, setSizerPlan] = useState<{ risk: number; stop: number; symbol: string } | null>(null);
  const [reviewAfter, setReviewAfter] = useState<{ afterId: string | null; symbol: string } | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editTxId, setEditTxId] = useState<string | null>(null);
  const [shownOriginal, setShownOriginal] = useState<string | null>(null);
  // Activity paging (Dec 25, 2026): the full ledger, newest first, a page at a time.
  const [activityShown, setActivityShown] = useState(ACTIVITY_FIRST_PAGE);

  const prices = useMemo(() => quoteMap(quotes), [quotes]);
  // A ticker typed here that isn't held, watched or on an order still gets a live quote: the store
  // adds it to the price refresh while it's selected (after a short pause in typing).
  // (Also when it came from a link, e.g. /app/trade?symbol=CRWD, rather than the ticker box.)
  const typedSymbol = normalizeSymbol(symbol);
  useQuoteWatch(typedSymbol, 400);

  // Order basket (Dec 28, 2026): several trades reviewed and placed together, plus saved baskets.
  // Per storage scope; synced with a signed-in account (src/lib/use-basket.ts).
  const basketStore = useBasket(storageScope);
  const { lines: basket, setLines: setBasket } = basketStore;
  const [basketReview, setBasketReview] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const compareParam = searchParams.get("compare") === "1";
  const [basketResults, setBasketResults] = useState<LineResult[] | null>(null);
  useQuoteWatch(basket.map((l) => l.symbol));

  // Dec 29, 2026: Add to basket clears the quantity, which removes the estimate, nudges and the
  // Discipline preview above the buttons (~100 px) and adds the "Added …" notice, so the page jumped.
  // Keep the Add to basket button where it was on screen: measure it before the change, scroll by the
  // difference right after the re-render (before paint).
  const keepAddButtonAt = useRef<number | null>(null);
  // Dec 29, 2026: "Is this your plan, or the news?" before a trade / basket add right after news (never blocks).
  const [newsAsk, setNewsAsk] = useState<{ hit: NudgeHit; symbol: string; via: "trade" | "basket" } | null>(null);
  const newsPass = useRef(false);
  const tradeFormRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const before = keepAddButtonAt.current;
    if (before === null) return;
    keepAddButtonAt.current = null;
    const el = document.getElementById("basket-add");
    if (!el) return;
    const delta = el.getBoundingClientRect().top - before;
    if (Math.abs(delta) > 1) window.scrollBy(0, delta);
  });

  if (!ready || !state) return <Loading header={false} variant="trade" />;

  // Base and Elite: the guided pre-trade checklist and the post-trade review prompt.
  const checklistOn = state.settings.preTradeChecklist && can("tradeChecklist");
  const reviewsOn = can("tradeReview");

  // The sell just placed (to review), or a sell picked from Recent activity.
  const reviewTx = reviewId
    ? (state.transactions.find((t) => t.id === reviewId) ?? null)
    : reviewAfter && reviewsOn
      ? (state.transactions
          .slice(Math.max(0, state.transactions.findIndex((t) => t.id === reviewAfter.afterId) + 1))
          .reverse()
          .find((t) => t.type === "sell" && t.symbol === reviewAfter.symbol && !t.review) ?? null)
      : null;
  const closeReview = () => {
    setReviewAfter(null);
    setReviewId(null);
  };

  const normalized = normalizeSymbol(symbol);
  // On the simulated feed every ticker gets a deterministic demo price. A symbol the
  // feed isn't quoting yet (e.g. a new ticker typed here) gets the same demo quote it
  // will be valued at once held, so the "use market price" shortcut always matches.
  const simulatedFeed = priceSourceOf(market) === "demo";
  const liveFeed = market.feed === "live";
  const quote = prices.get(normalized) ?? (simulatedFeed && isValidSymbol(normalized) ? demoQuote(normalized) : undefined);
  // On the live feed a market order needs a real quote for this symbol; it never falls back to a typed or simulated price.
  const liveQuote = quote && quote.source !== "demo" ? quote : undefined;
  const liveMarket = kind === "market" && liveFeed;
  const held = state.holdings.find((h) => h.symbol.toUpperCase() === normalized);
  const priceNum = parseAmount(price);
  // Price the order would execute at: the live quote for live market orders, otherwise the typed price.
  const execPrice = liveMarket ? (liveQuote?.price ?? null) : priceNum;
  // Realistic mode (v8) costs for this order type: market = slippage + commission, limit / stop = commission.
  const sizeCosts = realisticCosts(state, kind === "market" ? "market" : "order");
  // Buy in dollars: whole shares for the amount (costs included so a buy never spends more than it).
  const dollarsNum = parseAmount(dollars);
  const dollarSize =
    sizeBy === "dollars" && dollarsNum !== null && dollarsNum > 0 && execPrice !== null && execPrice > 0
      ? sharesForDollars({ amount: dollarsNum, price: execPrice, side: mode, costs: sizeCosts, held: held?.shares ?? 0, alreadyHeld: held?.shares ?? 0 })
      : null;
  const sharesNum = sizeBy === "dollars" ? (dollarSize && dollarSize.shares > 0 ? dollarSize.shares : null) : parseAmount(shares);
  /** Clears the quantity after an order (both the share count and the dollar amount). */
  const clearQty = () => {
    setShares("");
    setDollars("");
  };
  // Dec 29, 2026: with trades in the basket and an empty quantity, the main button reviews the basket
  // (it used to run the single-order checks and say "Enter a positive number of shares").
  const qtyText = sizeBy === "dollars" ? dollars : shares;
  const cta = ticketCta({ basketCount: basket.length, qty: qtyText });
  const addReady = canAddToBasket({ basketCount: basket.length, qty: qtyText, max: BASKET_MAX_LINES });
  const addHint = addAnotherHint({ basketCount: basket.length, qty: qtyText, sizeBy, max: BASKET_MAX_LINES });
  const openBasketReview = () => {
    setError("");
    setBasketResults(null);
    setBasketReview(true);
  };
  const estimated = sharesNum !== null && execPrice !== null ? sharesNum * execPrice : null;
  // Demo market orders execute at the price entered; flag one far from the current quote.
  const deviationPct =
    kind === "market" && !liveFeed && quote && priceNum !== null && priceNum > 0 ? ((priceNum - quote.price) / quote.price) * 100 : null;
  const liveFill = liveMarket && liveQuote ? resolveMarketFill(mode, priceNum, liveQuote) : null;
  const farFromMarket = deviationPct !== null && Math.abs(deviationPct) >= 5;

  // Bias Radar nudges for the trade being typed (gentle, never blocking).
  const nudges =
    kind === "market" && isValidSymbol(normalized) && sharesNum !== null && sharesNum > 0 && execPrice !== null && execPrice > 0
      ? previewTradeBiases(state.transactions, {
          side: mode,
          symbol: normalized,
          shares: sharesNum,
          price: execPrice,
          dayChange: quote?.changePercent,
          avgCost: held?.avgCost,
          // Buys go through the pre-trade checklist when it's on; a planned buy is never a FOMO/revenge flag.
          checklistPending: mode === "buy" && checklistOn,
        })
      : [];

  const useMarketPrice = () => {
    if (quote) setPrice(String(quote.price));
  };

  /** Realistic mode (v8): the fill a market trade gets after slippage and the confirmation's cost note. */
  const costed = (side: "buy" | "sell", px: number): { price: number; suffix: string } => {
    const c = realisticCosts(state, "market");
    if (!c) return { price: px, suffix: "" };
    return { price: slippedPrice(px, side, c.slippagePct), suffix: ` (realistic mode: ${costsLine(c)})` };
  };

  /** The ticket checks shared by placing an order and adding it to the basket (same messages either way). */
  const ticketError = (): string | null => {
    if (!isValidSymbol(symbol)) return "Enter a valid ticker symbol (letters, up to 12 chars).";
    // A new position must be a ticker the price service can quote (F29); selling an older one is fine.
    if (mode === "buy" && !isTradableSymbol(symbol) && !state?.holdings.some((h) => h.symbol.toUpperCase() === normalizeSymbol(symbol))) {
      return "Prices aren't available for that ticker. Use a US ticker like AAPL or BRK.B.";
    }
    if (sizeBy === "dollars" && (sharesNum === null || sharesNum <= 0)) {
      if (dollarsNum === null || dollarsNum <= 0) return "Enter a dollar amount above $0.";
      if (execPrice === null || execPrice <= 0) return liveMarket ? `No live price for ${normalized} yet, so the amount can't be turned into shares.` : `Enter a ${kind === "market" ? "price per share" : `${kind} price`} first, so the amount can be turned into shares.`;
      if (mode === "sell" && !held) return `You don't hold any ${normalized}.`;
      return `${formatCurrency(dollarsNum)} doesn't ${mode === "buy" ? "buy" : "sell"} one whole share at ${formatCurrency(execPrice)}${sizeCosts ? " after Realistic-mode costs" : ""}.`;
    }
    if (sharesNum === null || sharesNum <= 0) return "Enter a positive number of shares.";
    if (price.trim() && (priceNum === null || priceNum <= 0)) {
      return liveMarket ? "Enter a limit price above $0, or leave it empty to fill at the market." : "Enter a price per share above $0.";
    }
    if (!liveMarket && (priceNum === null || priceNum <= 0)) {
      return kind === "market" ? "Enter a price per share above $0." : `Enter a ${kind} price above $0.`;
    }
    // A ticker with no real price that we don't know and don't hold is most likely a typo.
    const knownSymbol = Boolean(held) || SYMBOL_DIRECTORY.some((entry) => entry.symbol === normalized);
    if (liveFeed && !liveQuote && !knownSymbol) return noLivePriceMessage(normalized);
    return null;
  };

  /** True when the news prompt opened (the trade waits for its answer); false to carry on now. */
  const newsGate = (via: "trade" | "basket"): boolean => {
    if (newsPass.current) {
      newsPass.current = false;
      return false;
    }
    const hit = newsNudgeFor({
      symbol: normalized,
      items: knownNews(normalized),
      viewed: viewedNews(normalized),
      lastTradeAt: lastTradeAt(state.transactions, normalized),
      off: Boolean(state.achievements.newsNudgeOff),
      answered: nudgeAnswered(),
    });
    if (!hit) return false;
    setNewsAsk({ hit, symbol: normalized, via });
    return true;
  };

  const answerNews = (choice: NewsNudgeChoice) => {
    const ask = newsAsk;
    if (!ask) return;
    setNewsAsk(null);
    markNudgeAnswered(ask.hit.id);
    if (choice === "never") actions.setNewsNudgeOff(true);
    else actions.recordNewsCheck({ s: ask.symbol, at: new Date().toISOString(), c: choice, ...(ask.via === "basket" ? { k: "basket" as const } : {}), m: Math.min(1440, ask.hit.minutes) });
    if (choice === "think") return;
    newsPass.current = true;
    if (ask.via === "basket") addToBasket();
    else tradeFormRef.current?.requestSubmit();
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    if (cta.kind === "review") {
      openBasketReview();
      return;
    }

    const ticketProblem = ticketError();
    if (ticketProblem || sharesNum === null) {
      setError(ticketProblem ?? "Enter a positive number of shares.");
      return;
    }
    if (newsGate("trade")) return;

    if (kind !== "market" && priceNum !== null) {
      if (mode === "buy" && checklistOn) {
        // Same three questions as a market buy; the order is placed once they're answered (or skipped).
        if (round2(sharesNum * priceNum) > state.cash + 1e-9) {
          setError(`Not enough cash. At ${formatCurrency(priceNum)} this order costs ${formatCurrency(sharesNum * priceNum)} but only ${formatCurrency(state.cash)} is available.`);
          return;
        }
        const sized = sizerPlan && sizerPlan.symbol === normalized ? sizerPlan : null;
        setChecklist({
          symbol: normalized,
          shares: sharesNum,
          price: priceNum,
          suggestedRisk: sized ? Math.min(sized.risk, sharesNum * priceNum) : undefined,
          suggestedExit: sized ? `Sell if it falls to ${formatCurrency(sized.stop)} (my stop).` : undefined,
          orderLabel: orderLabel({ side: "buy", type: kind }),
          orderType: kind,
          meta: { mood, dayChange: quote?.changePercent },
          at: "",
        });
        return;
      }
      try {
        actions.placeOrder({ symbol: normalized, side: mode, type: kind, shares: sharesNum, triggerPrice: priceNum });
        setNotice(
          `${orderLabel({ side: mode, type: kind })} order placed: ${formatNumber(sharesNum)} ${normalized}, ${orderCondition({ side: mode, type: kind, triggerPrice: priceNum })}.`,
        );
        track("trade_placed");
        clearQty();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Order could not be placed.");
      }
      return;
    }

    if (liveMarket && market.cached) {
      setError("Prices are refreshing. A market order fills at the live price, so try again in a moment (or place a limit order).");
      return;
    }
    if (liveMarket && !liveQuote) {
      setError(`No live price for ${normalized} right now, so a market order can't fill. Try again shortly or place a limit order.`);
      return;
    }
    const fill = resolveMarketFill(mode, priceNum, liveMarket ? liveQuote : undefined);
    if (!fill.ok) {
      setError(fill.error);
      return;
    }
    const at = fill.basis === "live" ? ` (real market price${liveQuote?.asOf ? `, as of ${formatAsOfET(liveQuote.asOf)}` : ""})` : "";

    try {
      const meta = { mood, dayChange: quote?.changePercent };
      if (mode === "buy" && checklistOn) {
        // Three quick questions first; the buy happens when they're answered (or skipped).
        const sized = sizerPlan && sizerPlan.symbol === normalized ? sizerPlan : null;
        setChecklist({
          symbol: normalized,
          shares: sharesNum,
          price: fill.price,
          suggestedRisk: sized ? Math.min(sized.risk, sharesNum * fill.price) : undefined,
          suggestedExit: sized ? `Sell if it falls to ${formatCurrency(sized.stop)} (my stop).` : undefined,
          meta,
          at,
        });
        return;
      }
      if (mode === "buy") {
        actions.buy({ symbol: normalized, shares: sharesNum, price: fill.price, ...meta });
        playTradeFx("buy", sharesNum, normalized, document.getElementById("trade-submit"));
        setNotice(`Bought ${formatNumber(sharesNum)} ${normalized} at ${formatCurrency(costed("buy", fill.price).price)}${at}${costed("buy", fill.price).suffix}.`);
      } else {
        const afterId = state.transactions.at(-1)?.id ?? null;
        actions.sell({ symbol: normalized, shares: sharesNum, price: fill.price, ...meta });
        playTradeFx("sell", sharesNum, normalized, document.getElementById("trade-submit"));
        setNotice(`Sold ${formatNumber(sharesNum)} ${normalized} at ${formatCurrency(costed("sell", fill.price).price)}${at}${costed("sell", fill.price).suffix}.`);
        setReviewAfter({ afterId, symbol: normalized });
      }
      track("trade_placed");
      clearQty();
      setMood(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Trade could not be completed.");
    }
  };

  /** Put a line in the basket and tell the user (the form keeps its symbol so another size or side is quick). */
  const pushToBasket = (line: BasketLine) => {
    try {
      const addBtn = document.getElementById("basket-add");
      keepAddButtonAt.current = addBtn ? addBtn.getBoundingClientRect().top : null;
      setBasket((cur) => addLine(cur, line));
      setNotice(addedNotice({ symbol: line.symbol, side: line.side, shares: formatNumber(line.shares), count: Math.min(basket.length + 1, BASKET_MAX_LINES), max: BASKET_MAX_LINES, plan: Boolean(line.plan) }));
      clearQty();
      setMood(undefined);
      setSizerPlan(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add to the basket.");
    }
  };

  const addToBasket = () => {
    setError("");
    setNotice("");
    const ticketProblem = ticketError();
    if (ticketProblem || sharesNum === null) {
      setError(ticketProblem ?? "Enter a positive number of shares.");
      return;
    }
    if (basket.length >= BASKET_MAX_LINES) {
      setError(`The basket holds up to ${BASKET_MAX_LINES} trades. Place or remove some first.`);
      return;
    }
    if (mode === "sell" && !held) {
      setError(`You don't hold any ${normalized}.`);
      return;
    }
    if (liveMarket && !liveQuote) {
      setError(`No live price for ${normalized} right now, so a market order can't be estimated. Try again shortly or use a limit order.`);
      return;
    }
    if (newsGate("basket")) return;
    const line: BasketLine = {
      ...basketLineStamp(),
      symbol: normalized,
      side: mode,
      kind,
      shares: sharesNum,
    };
    if (priceNum !== null && priceNum > 0) line.price = priceNum;
    if (kind === "market" && mood) line.mood = mood;
    if (mode === "buy" && checklistOn) {
      // Same three questions as a single buy; the answers (or a skip) go into the basket with the line.
      const px = kind === "market" ? (execPrice ?? quote?.price ?? 0) : (priceNum ?? 0);
      const sized = sizerPlan && sizerPlan.symbol === normalized ? sizerPlan : null;
      setChecklist({
        symbol: normalized,
        shares: sharesNum,
        price: px,
        suggestedRisk: sized ? Math.min(sized.risk, sharesNum * px) : undefined,
        suggestedExit: sized ? `Sell if it falls to ${formatCurrency(sized.stop)} (my stop).` : undefined,
        orderLabel: kind === "market" ? undefined : orderLabel({ side: "buy", type: kind }),
        meta: { mood, dayChange: quote?.changePercent },
        at: "",
        toBasket: line,
      });
      return;
    }
    pushToBasket(line);
  };

  const completeBuy = (plan: TradePlan | undefined) => {
    if (!checklist) return;
    const { symbol: sym, shares: qty, price: px, meta, at, orderType, toBasket } = checklist;
    setChecklist(null);
    if (toBasket) {
      pushToBasket(plan ? { ...toBasket, plan } : toBasket);
      return;
    }
    if (orderType) {
      try {
        actions.placeOrder({ symbol: sym, side: "buy", type: orderType, shares: qty, triggerPrice: px, plan });
        setNotice(
          `${orderLabel({ side: "buy", type: orderType })} order placed: ${formatNumber(qty)} ${sym}, ${orderCondition({ side: "buy", type: orderType, triggerPrice: px })}.${plan ? " Plan saved with the order." : ""}`,
        );
        track("trade_placed");
        clearQty();
        setMood(undefined);
        setSizerPlan(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Order could not be placed.");
      }
      return;
    }
    try {
      actions.buy({ symbol: sym, shares: qty, price: px, ...meta, plan });
      playTradeFx("buy", qty, sym, document.getElementById("trade-submit"));
      setNotice(`Bought ${formatNumber(qty)} ${sym} at ${formatCurrency(costed("buy", px).price)}${at}${costed("buy", px).suffix}.${plan ? " Plan saved with the trade." : ""}`);
      track("trade_placed");
      clearQty();
      setMood(undefined);
      setSizerPlan(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Trade could not be completed.");
    }
  };

  // ---- Basket estimates and placement ----
  const basketQuote = (sym: string): number | undefined => prices.get(sym)?.price ?? (simulatedFeed && isValidSymbol(sym) ? demoQuote(sym).price : undefined);
  const basketQuotes = basket.map((l) => basketQuote(l.symbol));
  const basketEstimates = basket.map((l, i) => estimateLine(l, basketQuotes[i], liveFeed, realisticCosts(state, l.kind === "market" ? "market" : "order")));
  const basketSum = basketTotals(basket, basketEstimates, state.cash);
  const basketBlocked = cashPrecheck(basketSum, state.cash);

  /** One basket line through exactly the single-order path (same checks, same fill, same ledger actions). */
  const placeLine = (line: BasketLine): LineOutcome => {
    const q = prices.get(line.symbol) ?? (simulatedFeed && isValidSymbol(line.symbol) ? demoQuote(line.symbol) : undefined);
    if (line.kind !== "market") {
      const triggerPrice = line.price ?? 0;
      actions.placeOrder({ symbol: line.symbol, side: line.side, type: line.kind, shares: line.shares, triggerPrice, plan: line.plan });
      return { status: "pending", detail: `${orderLabel({ side: line.side, type: line.kind })} order placed, ${orderCondition({ side: line.side, type: line.kind, triggerPrice })}.` };
    }
    const lq = q && q.source !== "demo" ? q : undefined;
    if (liveFeed && market.cached) throw new Error("Prices are refreshing. A market order fills at the live price, so try again in a moment.");
    if (liveFeed && !lq) throw new Error(`No live price for ${line.symbol} right now, so a market order can't fill.`);
    const fill = resolveMarketFill(line.side, line.price ?? null, liveFeed ? lq : undefined);
    if (!fill.ok) throw new Error(fill.error);
    const meta = { mood: line.mood, dayChange: q?.changePercent };
    if (line.side === "buy") actions.buy({ symbol: line.symbol, shares: line.shares, price: fill.price, ...meta, plan: line.plan });
    else actions.sell({ symbol: line.symbol, shares: line.shares, price: fill.price, ...meta });
    const c = costed(line.side, fill.price);
    return { status: "filled", detail: `${line.side === "buy" ? "Bought" : "Sold"} at ${formatCurrency(c.price)}${c.suffix}.` };
  };

  const placeAll = () => {
    if (basketBlocked || basket.length === 0) return;
    const results = placeBasket(basket, placeLine);
    for (const r of results) if (r.status !== "failed") track("trade_placed");
    setBasket(remainingAfter(basket, results));
    setBasketResults(results);
  };

  const activity = activityPage(state.transactions, activityShown);
  const recent = activity.rows;
  // Realistic mode (v8): what a market trade pays right now (null = off, or paused by a league).
  const marketCosts = realisticCosts(state, "market");
  const openOrders = state.orders.filter((o) => o.status === "open").reverse();
  // Only an order that is still open can be edited: one that fills or is canceled meanwhile closes the dialog.
  const editing = editId ? (state.orders.find((o) => o.id === editId && o.status === "open") ?? null) : null;
  // Filled trades (Dec 25, 2026): the trade being corrected, and the one account-wide reason edits are off (leagues).
  const editingTx = editTxId ? (state.transactions.find((t) => t.id === editTxId && (t.type === "buy" || t.type === "sell")) ?? null) : null;
  const leagueLock = state.leagues.length > 0;
  const closedOrders = state.orders.filter((o) => o.status !== "open").slice(-6).reverse();
  const priceLabel = liveMarket ? "Limit price (optional)" : kind === "market" ? "Price / share" : kind === "limit" ? "Limit price" : "Stop price";

  return (
    <div className="stack gap-lg animate-in">
      {/* The page title lives in app/app/trade/page.tsx so it is in the prerendered HTML. */}
      <div className="grid grid-2 trade-layout">
        <div className="stack gap-lg trade-col-main" style={{ minWidth: 0 }}>
        <RealisticTip />
        <Panel strong className="stack gap-md trade-order">
          <div className="row gap-sm" role="group" aria-label="Order side">
            <button
              type="button"
              className={`btn btn-sm ${mode === "buy" ? "btn-primary" : ""}`}
              onClick={() => {
                setMode("buy");
                setNotice("");
              }}
              aria-pressed={mode === "buy"}
            >
              <ArrowUpRight size={15} /> Buy
            </button>
            <button
              type="button"
              className={`btn btn-sm ${mode === "sell" ? "btn-primary" : ""}`}
              onClick={() => {
                setMode("sell");
                setNotice("");
              }}
              aria-pressed={mode === "sell"}
            >
              <ArrowDownLeft size={15} /> Sell
            </button>
            <span className="grow" />
            <span className="pill">Cash {formatCurrency(state.cash)}</span>
          </div>

          <div className="segmented" role="group" aria-label="Order type">
            {ORDER_KINDS.map((option) => (
              <button
                key={option.key}
                type="button"
                className={kind === option.key ? "active" : ""}
                onClick={() => {
                  // A price typed for one order type never carries over to another (no stale limit in a market order).
                  if (option.key !== kind) setPrice(option.key === "market" && !liveFeed && quote ? String(quote.price) : "");
                  setKind(option.key);
                  setNotice("");
                  setError("");
                }}
                aria-pressed={kind === option.key}
              >
                {option.label}
              </button>
            ))}
          </div>
          {[orderHelp(mode, kind, liveFeed)].flat().map((line, i) => (
            <span key={i} className="small muted" style={{ marginTop: i === 0 ? -6 : -12 }}>
              {line}
            </span>
          ))}

          <form ref={tradeFormRef} className="stack gap-md" onSubmit={submit}>
            <div className="field">
              <label htmlFor="symbol">Symbol</label>
              <div className="row gap-sm">
                <SymbolSearch
                  id="symbol"
                  value={symbol}
                  onChange={setSymbol}
                  className="grow"
                  describedBy={normalized ? "symbol-name" : undefined}
                />
                {isValidSymbol(normalized) ? <StarButton symbol={normalized} /> : null}
              </div>
              {normalized ? (
                <span id="symbol-name" className="small dim row wrap gap-sm">
                  {companyName(normalized) ?? (nameForSymbol(normalized) !== normalized ? nameForSymbol(normalized) : "")}
                  {isValidSymbol(normalized) && !(liveFeed && !liveQuote) ? <QuoteBadge quote={quote} showTime /> : null}
                  {liveFeed && isValidSymbol(normalized) && !liveQuote ? (
                    <span className="loss">{market.missing?.includes(normalized) ? "No live price (delisted or OTC?)" : "No real price yet"}</span>
                  ) : null}
                </span>
              ) : null}
              <button type="button" className="btn btn-sm browse-btn" onClick={() => setBrowseOpen(true)} data-testid="browse-stocks">
                Browse by sector, size or dividend
              </button>
            </div>

            <div className="row between wrap gap-sm qty-mode-row">
              <span id="qty-mode-label" className="small muted">
                Order by
              </span>
              <div className="segmented segmented-sm" role="group" aria-labelledby="qty-mode-label">
                {(["shares", "dollars"] as const).map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className={sizeBy === opt ? "active" : ""}
                    aria-pressed={sizeBy === opt}
                    data-testid={`qty-mode-${opt}`}
                    onClick={() => {
                      if (opt === sizeBy) return;
                      // Carry the current size across: dollars → its whole shares, shares → its estimated value.
                      if (opt === "shares" && dollarSize && dollarSize.shares > 0) setShares(String(dollarSize.shares));
                      if (opt === "dollars") {
                        const n = parseAmount(shares);
                        setDollars(n !== null && n > 0 && execPrice !== null && execPrice > 0 ? (Math.round(n * execPrice * 100) / 100).toFixed(2) : "");
                      }
                      setSizeBy(opt);
                      setError("");
                    }}
                  >
                    {opt === "shares" ? "Shares" : "$ Amount"}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-2">
              <div className="field">
                <label htmlFor="shares">{sizeBy === "dollars" ? (mode === "buy" ? "Amount to spend ($)" : "Amount to sell ($)") : "Shares"}</label>
                <div className="row gap-sm qty-input-row">
                  <input
                    id="shares"
                    className="input grow"
                    inputMode="decimal"
                    value={sizeBy === "dollars" ? dollars : shares}
                    onChange={(e) => (sizeBy === "dollars" ? setDollars(e.target.value) : setShares(e.target.value))}
                    placeholder={sizeBy === "dollars" ? "$0.00" : "0"}
                    aria-describedby={sizeBy === "dollars" ? "dollar-shares" : undefined}
                  />
                  <button
                    type="button"
                    className="btn btn-sm qty-max"
                    data-testid="qty-max"
                    title={mode === "buy" ? "Most whole shares your cash pays for (Realistic costs included)" : "Every share you hold"}
                    onClick={() => {
                      setNotice("");
                      const m = maxShares({ side: mode, cash: state.cash, price: execPrice, costs: sizeCosts, held: held?.shares ?? 0 });
                      if (m.shares <= 0) {
                        setError(
                          mode === "sell"
                            ? isValidSymbol(normalized)
                              ? `You don't hold any ${normalized}.`
                              : "Pick a ticker you hold first."
                            : execPrice === null || execPrice <= 0
                              ? liveMarket
                                ? "Pick a ticker with a live price first."
                                : `Enter a ${kind === "market" ? "price per share" : `${kind} price`} first.`
                              : `Your ${formatCurrency(state.cash)} cash doesn't cover one share at ${formatCurrency(execPrice)}.`,
                        );
                        return;
                      }
                      setError("");
                      setSizeBy("shares");
                      setShares(String(m.shares));
                      setDollars("");
                    }}
                  >
                    Max
                  </button>
                </div>
                {sizeBy === "dollars" ? (
                  <span id="dollar-shares" className="small dim" data-testid="dollar-shares" aria-live="polite">
                    {dollarSize
                      ? dollarSize.shares > 0
                        ? `≈ ${formatNumber(dollarSize.shares)} share${dollarSize.shares === 1 ? "" : "s"} at ${formatCurrency(dollarSize.fill)}${sizeCosts ? ` (${mode === "buy" ? "incl." : "after"} realistic costs)` : ""}: ${mode === "buy" ? "costs" : "brings in"} ${formatCurrency(dollarSize.amount)}${dollarSize.leftover > 0 ? `, ${formatCurrency(dollarSize.leftover)} left over` : ""}${dollarSize.cappedAtHeld ? " (all you hold)" : ""}`
                        : `Not enough for one whole share at ${formatCurrency(dollarSize.fill)}.`
                      : execPrice === null || execPrice <= 0
                        ? liveMarket
                          ? "Pick a ticker to see how many shares that buys."
                          : `Enter the ${kind === "market" ? "price" : `${kind} price`} to see how many shares.`
                        : "Whole shares only; the rest stays in cash."}
                  </span>
                ) : null}
                {mode === "sell" && held ? (
                  <button type="button" className="small dim" style={{ textAlign: "left", background: "none", border: "none", cursor: "pointer", padding: 0 }} onClick={() => {
                    setSizeBy("shares");
                    setShares(String(held.shares));
                  }}>
                    You hold {formatNumber(held.shares)} — sell all
                  </button>
                ) : null}
              </div>
              <div className="field">
                <label htmlFor="price">{priceLabel}</label>
                <input
                  id="price"
                  className="input"
                  inputMode="decimal"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder={liveMarket ? "Market" : "0.00"}
                />
                {quote ? (
                  <button type="button" className="small dim" style={{ textAlign: "left", background: "none", border: "none", cursor: "pointer", padding: 0 }} onClick={useMarketPrice}>
                    Market {formatCurrency(quote.price)}{liveMarket ? " — set as limit" : kind === "market" ? " — use it" : " — start from it"}
                  </button>
                ) : null}
              </div>
            </div>

            {mode === "buy" ? (
              <SizeIt
                accountValue={summary?.total ?? state.cash}
                cash={state.cash}
                entryPrice={execPrice ?? quote?.price}
                symbol={isValidSymbol(normalized) ? normalized : ""}
                maxAffordable={(n) => {
                  const px = execPrice ?? quote?.price;
                  return px ? sizerFill({ sizerShares: n, cash: state.cash, price: px, costs: sizeCosts }) : 0;
                }}
                onUse={({ shares: qty, risk, stop }) => {
                  setSizeBy("shares");
                  setShares(String(qty));
                  setDollars("");
                  setSizerPlan({ risk, stop, symbol: normalized });
                  window.setTimeout(() => document.getElementById("shares")?.focus(), 0);
                }}
              />
            ) : null}

            {estimated !== null && sizeBy === "shares" ? (
              <div className="row between">
                <span className="muted small">
                  {liveMarket ? "At the real price, est." : kind === "market" ? "Estimated" : `At your ${kind} price, est.`} {mode === "buy" ? "cost" : "proceeds"}
                </span>
                <strong>{formatCurrency(estimated)}</strong>
              </div>
            ) : null}

            {liveFill && !liveFill.ok ? (
              <div className="nudge small" role="note">
                <Lightbulb size={16} />
                <span>{liveFill.error} Clear the price to fill at the market.</span>
              </div>
            ) : null}

            {farFromMarket && quote && deviationPct !== null ? (
              <div className="nudge small" role="note">
                <Lightbulb size={16} />
                <span>
                  <strong>Check the price.</strong> {formatCurrency(priceNum ?? 0)} is {formatPercent(Math.abs(deviationPct), false, 0)}{" "}
                  {deviationPct > 0 ? "above" : "below"} the market ({formatCurrency(quote.price)}). Paper trades fill at the
                  price you enter, so this would {mode === "buy" ? (deviationPct > 0 ? "start you at a loss" : "book an instant paper gain") : deviationPct > 0 ? "book a gain the market isn't offering" : "sell below what the market pays"}.{" "}
                  <button type="button" className="link-btn" onClick={useMarketPrice}>
                    Use {formatCurrency(quote.price)}
                  </button>
                </span>
              </div>
            ) : null}

            {kind === "market" ? (
              <div className="field">
                <span id="mood-label" className="small muted">
                  How are you feeling? <span className="dim">(optional)</span>
                </span>
                <div className="mood-row" role="group" aria-labelledby="mood-label">
                  {MOODS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="mood-pick"
                      aria-pressed={mood === m}
                      onClick={() => setMood((cur) => (cur === m ? undefined : m))}
                    >
                      <span aria-hidden="true">{MOOD_INFO[m].emoji}</span> {MOOD_INFO[m].label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {nudges.length ? (
              <div className="stack gap-sm" aria-live="polite">
                {nudges.map((n) => (
                  <div key={n.bias} className="nudge small" role="note">
                    <Lightbulb size={16} />
                    <span>
                      <strong>{n.soft ? `Heads up (${inSentence(n.title)} check):` : `Bias check: ${n.title}.`}</strong> {n.body}
                    </span>
                  </div>
                ))}
                <span className="small dim">Just a nudge — you can still place this trade. Educational only, not advice.</span>
              </div>
            ) : null}

            <DisciplinePreviewLine
              trades={
                isValidSymbol(normalized) && sharesNum !== null && sharesNum > 0 && execPrice !== null && execPrice > 0
                  ? [
                      {
                        side: mode,
                        symbol: normalized,
                        shares: sharesNum,
                        price: execPrice,
                        kind,
                        planned: mode === "buy" && checklistOn,
                        dayChange: quote?.changePercent,
                        // Dec 29, 2026: what the cash is charged (Realistic slippage + commission), so an over-cash buy reads "Not enough cash".
                        fill: kind === "market" ? fillPrice(execPrice, mode, sizeCosts) : execPrice,
                        ...(sizeCosts?.fee ? { fee: sizeCosts.fee } : {}),
                      },
                    ]
                  : []
              }
              amountMode={sizeBy === "dollars"}
              onUseMax={(s) => {
                // Same as tapping Max: the most whole shares the cash pays for (costs included).
                setNotice("");
                setError("");
                if (sizeBy === "dollars") setDollars(s.maxCost.toFixed(2));
                else setShares(String(s.maxShares));
              }}
            />

            <div aria-live="polite" className="stack gap-sm">
              {error ? (
                <span className="form-error" role="alert">
                  {error}
                </span>
              ) : null}
              {notice ? <span className="form-ok">{notice}</span> : null}
            </div>

            {kind === "market" && marketCosts ? (
              <span className="small dim realistic-hint">{costsHint(marketCosts, "market")}</span>
            ) : kind !== "market" && realisticCosts(state, "order") ? (
              <span className="small dim realistic-hint">{costsHint(realisticCosts(state, "order"), "order")}</span>
            ) : realisticPaused(state) ? (
              <span className="small dim realistic-hint">Realistic mode is paused while you&apos;re in a friend league.</span>
            ) : null}

            {mode === "buy" ? (
              <span className="small dim">
                {!can("tradeChecklist") ? (
                  <>
                    Plan every buy with the pre-trade checklist (why, exit plan, risk).{" "}
                    <Link href="/pricing?feature=tradeChecklist" className="text-link">
                      Included in Base
                    </Link>
                  </>
                ) : checklistOn ? (
                  kind === "market" ? (
                    "You'll answer 3 quick questions (why, exit plan, risk) before the buy goes through."
                  ) : (
                    "You'll answer 3 quick questions (why, exit plan, risk) before the order is placed."
                  )
                ) : (
                  "Pre-trade checklist is off (Settings)."
                )}
              </span>
            ) : null}

            <div className="row gap-sm trade-submit-row">
              {cta.kind === "review" ? (
                // type="button": Enter in a form field never opens the review by surprise.
                <button type="button" id="trade-submit" className="btn btn-primary" data-cta="review" onClick={openBasketReview}>
                  <ShoppingBasket size={15} /> {cta.label}
                </button>
              ) : (
                <button type="submit" id="trade-submit" className="btn btn-primary" data-cta="order">
                  {kind === "market"
                    ? mode === "buy"
                      ? "Buy shares"
                      : "Sell shares"
                    : `Place ${orderLabel({ side: mode, type: kind }).toLowerCase()} order`}
                </button>
              )}
              <button
                type="button"
                id="basket-add"
                className="btn"
                onClick={addToBasket}
                disabled={!addReady}
                aria-describedby={addHint ? "basket-add-hint" : undefined}
                title={basket.length >= BASKET_MAX_LINES ? `The basket holds up to ${BASKET_MAX_LINES} trades` : addReady ? "Line this trade up and place several together" : sizeBy === "dollars" ? "Enter an amount first" : "Enter shares first"}
              >
                <ShoppingBasket size={15} /> Add to basket
                {basket.length ? (
                  <span className="pill pill-primary pill-compact basket-chip" data-testid="basket-chip" aria-label={`(${basket.length} in basket)`}>
                    {basket.length}
                  </span>
                ) : null}
              </button>
            </div>
            {addHint ? (
              <span id="basket-add-hint" className="small dim basket-add-hint" data-testid="basket-add-hint">
                {addHint}
              </span>
            ) : null}
          </form>
        </Panel>
        <div className="trade-sizer">
        {basket.length || basketStore.saved.length ? (
          <BasketPanel
            library={basketStore}
            lines={basket}
            estimates={basketEstimates}
            quotes={basketQuotes}
            totals={basketSum}
            cash={state.cash}
            liveFeed={liveFeed}
            onShares={(id, n) => setBasket((cur) => cur.map((l) => (l.id === id ? { ...l, shares: n } : l)))}
            onRemove={(id) => setBasket((cur) => cur.filter((l) => l.id !== id))}
            onClear={() => setBasket([])}
            onReview={openBasketReview}
          />
        ) : null}
        {mode === "buy" ? (
          <PositionSizer
            accountValue={summary?.total ?? state.cash}
            cash={state.cash}
            entryPrice={execPrice ?? quote?.price}
            symbol={isValidSymbol(normalized) ? normalized : ""}
            onUse={({ shares: qty, risk, stop }) => {
              setSizeBy("shares");
              setShares(String(qty));
              setSizerPlan({ risk, stop, symbol: normalized });
            }}
          />
        ) : null}
        {isValidSymbol(normalized) ? <CompareCoach symbol={normalized} autoFocus={compareParam} /> : null}
        {isValidSymbol(normalized) ? <TradeNews symbol={normalized} /> : null}
        </div>
        </div>

        <Panel className="stack gap-md trade-activity">
          <div className="row between wrap gap-sm">
            <strong>Activity</strong>
            {activity.total > ACTIVITY_FIRST_PAGE ? (
              <span className="small muted" data-testid="activity-count">
                Showing {formatNumber(recent.length)} of {formatNumber(activity.total)}
              </span>
            ) : null}
          </div>
          {leagueLock && recent.some((tx) => (tx.type === "buy" || tx.type === "sell") && !isStarterTx(tx)) ? (
            <span className="small muted">Filled trades can&apos;t be edited while you&apos;re in a friend league, so league standings stay fair.</span>
          ) : null}
          {recent.length === 0 ? (
            <EmptyState icon={<ArrowLeftRight size={24} />} title="No trades yet" hint="Pick a ticker, choose how many shares, and place your first practice trade. It's all play money." action={{ label: "Start a trade", onClick: () => document.getElementById("symbol")?.focus() }} />
          ) : (
            <div className="list">
              {recent.map((tx) => (
                <div key={tx.id} className="list-row">
                  <span className="sym-badge" style={{ textTransform: "capitalize", fontSize: 11 }}>
                    {tx.type}
                  </span>
                  <div className="grow stack" style={{ gap: 2 }}>
                    <div className="row between">
                      <SymTitle
                        symbol={tx.symbol ?? "Cash"}
                        detail={tx.type !== "order" && tx.type !== "split" && tx.shares && tx.price ? ` · ${formatNumber(tx.shares)} @ ${formatCurrency(tx.price)}` : ""}
                      />
                      {isOrderEditNote(tx) ? (
                        <span className="small muted">Edited</span>
                      ) : tx.type === "order" ? (
                        <span className="small loss">No fill</span>
                      ) : tx.type === "split" ? (
                        <span className="small muted">Shares adjusted</span>
                      ) : (
                        <span className={tx.type === "sell" || tx.type === "deposit" ? "gain" : ""}>
                          {tx.type === "buy" || tx.type === "withdraw" ? "−" : "+"}
                          {formatCurrency(tx.amount)}
                        </span>
                      )}
                    </div>
                    {tx.note && tx.note !== "Opening position" && tx.note !== "Starting balance" ? (
                      <span className="small muted">{tx.note}</span>
                    ) : null}
                    {tx.fee || tx.slippagePct ? <span className="small muted trade-costs">Includes {costsLine(tx)}</span> : null}
                    {(tx.type === "buy" || tx.type === "sell") && (tx.edits?.length || !tradeEditBlock(state, tx)) ? (
                      <span className="row gap-sm wrap small">
                        {tx.edits?.length ? (
                          <button
                            type="button"
                            className="pill pill-compact trade-edited"
                            aria-expanded={shownOriginal === tx.id}
                            onClick={() => setShownOriginal((v) => (v === tx.id ? null : tx.id))}
                          >
                            Edited
                          </button>
                        ) : null}
                        {shownOriginal === tx.id ? <span className="muted">{originalSummary(tx)}</span> : null}
                        {!tradeEditBlock(state, tx) ? (
                          <button
                            type="button"
                            className="link-btn small"
                            aria-label={`Edit ${tx.type} of ${tx.symbol ?? ""}`}
                            onClick={() => {
                              setError("");
                              setEditTxId(tx.id);
                            }}
                          >
                            <Pencil size={12} /> Edit
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                    <div className="row between small dim">
                      <span>{isStarterTx(tx) ? "Starter" : formatRelativeDay(tx.createdAt)}</span>
                      {tx.realizedGain !== undefined ? (
                        <span className="row gap-sm">
                          <span className={tx.realizedGain >= 0 ? "gain" : "loss"}>realized {formatCurrency(tx.realizedGain)}</span>
                          {tx.type === "sell" ? (
                            tx.review ? (
                              <span className="pill pill-compact" title={tx.review.lesson || "Reviewed"}>
                                {"★".repeat(tx.review.rating)}
                              </span>
                            ) : reviewsOn ? (
                              <button type="button" className="link-btn small" onClick={() => setReviewId(tx.id)}>
                                <NotebookPen size={12} /> Review
                              </button>
                            ) : (
                              <Link href="/pricing?feature=tradeReview" className="link-btn small" title="Post-trade review is part of Base">
                                <NotebookPen size={12} /> Review <LockTag feature="tradeReview" />
                              </Link>
                            )
                          ) : null}
                          {tx.type === "sell" ? <ShareTradeButton txId={tx.id} symbol={tx.symbol} /> : null}
                        </span>
                      ) : tx.mood ? (
                        <span>
                          {MOOD_INFO[tx.mood].emoji} {MOOD_INFO[tx.mood].label}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {activity.remaining > 0 || recent.length > ACTIVITY_FIRST_PAGE ? (
            <div className="row gap-sm wrap">
              {activity.remaining > 0 ? (
                <>
                  <button type="button" className="btn btn-sm" data-testid="activity-more" onClick={() => setActivityShown((n) => n + activity.nextStep)}>
                    <ChevronDown size={14} /> Show {formatNumber(activity.nextStep)} more
                  </button>
                  {activity.remaining > activity.nextStep ? (
                    <button type="button" className="btn btn-sm" data-testid="activity-all" onClick={() => setActivityShown(activity.total)}>
                      Show all {formatNumber(activity.total)}
                    </button>
                  ) : null}
                </>
              ) : null}
              {recent.length > ACTIVITY_FIRST_PAGE ? (
                <button type="button" className="btn btn-sm" onClick={() => setActivityShown(ACTIVITY_FIRST_PAGE)}>
                  Show fewer
                </button>
              ) : null}
            </div>
          ) : null}
        </Panel>
      </div>

      <Panel className="stack gap-md" >
        <div className="row between wrap gap-sm">
          <strong className="row gap-sm">
            <Clock3 size={17} /> Open orders
            {openOrders.length ? <span className="pill pill-primary pill-compact">{openOrders.length}</span> : null}
          </strong>
          <span className="small muted">Checked on every price update while Sentia is open.</span>
        </div>
        {openOrders.length === 0 ? (
          <EmptyState title="No open orders" hint="Choose Limit or Stop above to place an order that waits for your price." />
        ) : (
          <div className="list">
            {openOrders.map((order) => (
              <OrderRow
                key={order.id}
                order={order}
                price={prices.get(order.symbol)?.price}
                onCancel={() => actions.cancelOrder(order.id)}
                onEdit={() => {
                  setError("");
                  setEditId(order.id);
                }}
              />
            ))}
          </div>
        )}
        {closedOrders.length ? (
          <>
            <div className="row between wrap gap-sm" style={{ marginTop: 4 }}>
              <span className="eyebrow">Recent order history</span>
              <button type="button" className="btn btn-sm" onClick={actions.clearClosedOrders}>
                Clear history
              </button>
            </div>
            <div className="list">
              {closedOrders.map((order) => (
                <OrderRow key={order.id} order={order} />
              ))}
            </div>
          </>
        ) : null}
      </Panel>

      <BasketDock count={basket.length} hidden={basketReview} onReview={openBasketReview} />

      {browseOpen ? (
        <BrowseStocksDialog
          open={browseOpen}
          onClose={() => setBrowseOpen(false)}
          onPick={(s) => {
            setSymbol(s);
            setNotice("");
            setError("");
          }}
        />
      ) : null}
      <NewsNudgeDialog open={newsAsk !== null} symbol={newsAsk?.symbol ?? ""} hit={newsAsk?.hit ?? null} via={newsAsk?.via ?? "trade"} onChoose={answerNews} />
      <BasketReviewDialog
        open={basketReview}
        lines={basket}
        estimates={basketEstimates}
        totals={basketSum}
        cash={state.cash}
        liveFeed={liveFeed}
        blocked={basketBlocked}
        results={basketResults}
        discipline={
          <DisciplinePreviewLine
            testId="basket-disc-preview"
            trades={basket.flatMap((l, i) => {
              const px = l.kind === "market" ? (basketEstimates[i]?.price ?? basketQuotes[i]) : l.price;
              const fee = realisticCosts(state, l.kind === "market" ? "market" : "order")?.fee ?? 0;
              return px && px > 0
                ? [{ side: l.side, symbol: l.symbol, shares: l.shares, price: px, kind: l.kind, planned: Boolean(l.plan), dayChange: prices.get(l.symbol)?.changePercent, fill: px, ref: l.id, ...(fee > 0 ? { fee } : {}) }]
                : [];
            })}
            basket
            onUseMax={(s) => {
              if (s.ref) setBasket((cur) => cur.map((l) => (l.id === s.ref ? { ...l, shares: s.maxShares } : l)));
            }}
          />
        }
        onPlace={placeAll}
        onClose={() => {
          setBasketReview(false);
          setBasketResults(null);
        }}
      />

      {editingTx ? (
        <TradeEditDialog
          tx={editingTx}
          state={state}
          onClose={() => setEditTxId(null)}
          onSave={(input, dayRange) => {
            // Throws a readable message (shown in the dialog) when the edit isn't allowed.
            actions.editTrade(editingTx.id, input, dayRange);
            setEditTxId(null);
            setNotice(`Trade updated. Cash, positions and performance were recomputed from ${formatDate(editingTx.createdAt)} on.`);
          }}
        />
      ) : null}

      {editing ? (
        <EditOrderDialog
          order={editing}
          price={prices.get(editing.symbol)?.price}
          onClose={() => setEditId(null)}
          onSave={(edit) => {
            // Throws a readable message (shown in the dialog) when the change isn't allowed.
            actions.editOrder(editing.id, edit);
            setEditId(null);
            setNotice(`${orderLabel({ side: editing.side, type: edit.type })} order for ${editing.symbol} updated.`);
          }}
        />
      ) : null}

      {settled || checklist || reviewTx ? (
        <>
          <PreTradeChecklist
            draft={checklist}
            onConfirm={(plan) => completeBuy(plan)}
            onSkip={() => completeBuy(undefined)}
            onCancel={() => setChecklist(null)}
          />
          <TradeReviewDialog
            tx={reviewTx}
            onClose={closeReview}
            onSave={(rating, lesson) => {
              if (!reviewTx) return;
              try {
                actions.reviewTrade(reviewTx.id, { rating, lesson });
                setNotice("Review saved to your trade journal.");
              } catch (err) {
                setError(err instanceof Error ? err.message : "Couldn't save the review.");
              }
              closeReview();
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/** "today", "yesterday", "3 days ago", or the date. */
function editedWhen(iso: string): string {
  const rel = formatRelativeDay(iso);
  return rel === "Today" || rel === "Yesterday" ? rel.toLowerCase() : rel;
}

const STATUS_CLASS: Record<PendingOrder["status"], string> = {
  open: "pill-primary",
  filled: "pill-accent",
  cancelled: "",
  rejected: "pill-loss",
};

function OrderRow({ order, price, onCancel, onEdit }: { order: PendingOrder; price?: number; onCancel?: () => void; onEdit?: () => void }) {
  const detail =
    order.status === "filled" && order.fillPrice !== undefined
      ? `Filled at ${formatCurrency(order.fillPrice)} · ${formatRelativeDay(order.filledAt ?? order.updatedAt)}`
      : order.status === "rejected"
        ? `Rejected: ${order.reason ?? "could not fill"}`
        : order.status === "cancelled"
          ? `Canceled · ${formatRelativeDay(order.updatedAt)}`
          : `${orderCondition(order)}${price !== undefined ? ` · now ${formatCurrency(price)}` : ""}${order.editedAt ? ` · edited ${editedWhen(order.editedAt)}` : ""}`;
  return (
    <div className="list-row order-row">
      <span className={`pill ${STATUS_CLASS[order.status]}`} style={{ minWidth: 86, justifyContent: "center", textTransform: "capitalize" }}>
        {order.status === "cancelled" ? "canceled" : order.status}
      </span>
      <div className="grow stack" style={{ gap: 2, minWidth: 0 }}>
        <strong>
          {orderLabel(order)} · {formatNumber(order.shares)} {order.symbol} @ {formatCurrency(order.triggerPrice)}
        </strong>
        <span className="small dim">{detail}</span>
      </div>
      {order.status === "open" && (onEdit || onCancel) ? (
        <span className="row gap-sm order-actions">
          {onEdit ? (
            <button type="button" className="btn btn-sm" onClick={onEdit} aria-label={`Edit ${orderLabel(order)} order for ${order.symbol}`}>
              <Pencil size={14} /> Edit
            </button>
          ) : null}
          {onCancel ? (
            <button type="button" className="btn btn-sm btn-danger" onClick={onCancel} aria-label={`Cancel ${orderLabel(order)} order for ${order.symbol}`}>
              <X size={14} /> Cancel
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}