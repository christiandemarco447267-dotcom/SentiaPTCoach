// Order basket (Dec 28, 2026): line up several trades on the Trade page, review them together and place
// them in one go ("5 GOOGL and 10 MSFT, then check out"). Pure helpers (unit-tested in basket-dec28.test.ts).
//
// Rules:
// - At most BASKET_MAX_LINES lines. Each line is a normal ticket: symbol, side, shares, order type
//   (market / limit / stop) and its price (the optional protective limit for a market order, the
//   trigger price for limit / stop), plus the mood and pre-trade plan the single-order flow collects.
// - Placement order: every SELL line first (in the order listed), then every BUY line (in the order
//   listed), so market-sell proceeds are in cash before the buys need it.
// - Cash pre-check: if the estimated cost of all buy lines (including Realistic-mode slippage and
//   commission) is more than cash now plus the estimated proceeds of the market sell lines, nothing is
//   placed. Limit / stop sells don't count as funding (they may never fill).
// - Each line then goes through exactly the same validation and fill path as a single order. A line
//   that fails doesn't stop the others; it stays in the basket with its reason.
// - Saved per storage scope in localStorage (like the coach chat). Since Dec 28, 2026 evening the saved
//   record also holds up to 5 named baskets, and for a signed-in account it rides with the account save
//   (extras.basket, checked by the Worker with the same rules: worker/src/basket-doc.ts), so it's the same
//   basket on every device. Newest change wins, the basket and its saved baskets together. Guests stay
//   device-only. On sign-in, a signed-out basket on this device is moved into the account's (see
//   moveGuestBasket).
// - Saved baskets: a name (1–40 characters; saving under a name that exists replaces it), up to 10 lines
//   each. Saved lines keep side, shares, order type and limit/stop price; a market line forgets its price so
//   loading it uses the live price then. Loading either replaces the basket or adds to it (never past 10).
import { slippedPrice, type TradeCosts } from "./realistic";
import { round2 } from "./portfolio";
import { MOODS, type Mood, type TradePlan } from "./types";
import { LIMITS } from "./validation";
import { formatCurrency } from "./format";
import { cleanBasketDoc, cleanBasketName, newerBasketDoc, type BasketDocData, type SavedBasketData } from "../../worker/src/basket-doc";

export const BASKET_MAX_LINES = LIMITS.basketMaxLines;
export const SAVED_BASKETS_MAX = LIMITS.savedBasketsMax;
export const BASKET_NAME_MAX = LIMITS.basketNameMax;

export type BasketSide = "buy" | "sell";
export type BasketKind = "market" | "limit" | "stop";

export type BasketLine = {
  id: string;
  symbol: string;
  side: BasketSide;
  kind: BasketKind;
  shares: number;
  /** Market: optional protective limit (live feed) or the fill price (simulated feed). Limit / stop: the trigger price. */
  price?: number;
  mood?: Mood;
  plan?: TradePlan;
  addedAt: string;
};

export type LineEstimate = {
  /** Price per share used for the estimate (after slippage for market orders), or null when no price is known yet. */
  price: number | null;
  /** Cost (buy, incl. commission) or proceeds (sell, after commission); null when no price is known. */
  amount: number | null;
};

export type BasketTotals = {
  buys: number;
  sells: number;
  /** Proceeds of market sells only: the part of `sells` that can fund buys right away. */
  fundingSells: number;
  cashAfter: number;
  /** Lines with no price yet (no quote and no typed price); left out of the totals. */
  unpriced: number;
};

export function basketKey(scope: string): string {
  return `sentia.basket.v1:${scope}`;
}

/** The price a line would be estimated at before costs: the market quote for a market order (or the typed price on the simulated feed), else its trigger price. */
export function linePrice(line: Pick<BasketLine, "kind" | "price">, quotePrice: number | undefined, liveFeed: boolean): number | null {
  if (line.kind !== "market") return line.price && line.price > 0 ? line.price : null;
  if (liveFeed) return quotePrice && quotePrice > 0 ? quotePrice : null;
  return line.price && line.price > 0 ? line.price : quotePrice && quotePrice > 0 ? quotePrice : null;
}

/**
 * Estimated cost / proceeds of one line. `costs` are the Realistic-mode costs for that kind of order
 * (realisticCosts(state, "market" | "order")): market orders pay slippage + commission, limit / stop
 * orders the commission only (same as the ledger).
 */
export function estimateLine(line: BasketLine, quotePrice: number | undefined, liveFeed: boolean, costs: TradeCosts | null): LineEstimate {
  const base = linePrice(line, quotePrice, liveFeed);
  if (base === null) return { price: null, amount: null };
  const px = line.kind === "market" && costs ? slippedPrice(base, line.side, costs.slippagePct) : base;
  const fee = costs?.fee && costs.fee > 0 ? costs.fee : 0;
  const gross = line.shares * px;
  return { price: px, amount: round2(line.side === "buy" ? gross + fee : Math.max(0, gross - fee)) };
}

export function basketTotals(lines: readonly BasketLine[], estimates: readonly LineEstimate[], cash: number): BasketTotals {
  let buys = 0;
  let sells = 0;
  let fundingSells = 0;
  let unpriced = 0;
  lines.forEach((line, i) => {
    const amt = estimates[i]?.amount;
    if (amt === null || amt === undefined) {
      unpriced += 1;
      return;
    }
    if (line.side === "buy") buys += amt;
    else {
      sells += amt;
      if (line.kind === "market") fundingSells += amt;
    }
  });
  buys = round2(buys);
  sells = round2(sells);
  fundingSells = round2(fundingSells);
  return { buys, sells, fundingSells, cashAfter: round2(cash + sells - buys), unpriced };
}

/** The message that blocks "Place all" when the buys can't be paid for, or null when cash covers them. */
export function cashPrecheck(totals: BasketTotals, cash: number): string | null {
  const available = round2(cash + totals.fundingSells);
  if (totals.buys <= available + 1e-9) return null;
  const short = round2(totals.buys - available);
  const from = totals.fundingSells > 0 ? `${formatCurrency(cash)} cash plus ${formatCurrency(totals.fundingSells)} from market sells` : `${formatCurrency(cash)} cash`;
  return `Not enough cash for this basket. The buys come to about ${formatCurrency(totals.buys)} but you have ${from} (${formatCurrency(short)} short). Lower some quantities or remove a line. Nothing was placed.`;
}

/** Sells first (listed order), then buys (listed order). */
export function placementOrder<T extends Pick<BasketLine, "side">>(lines: readonly T[]): T[] {
  return [...lines.filter((l) => l.side === "sell"), ...lines.filter((l) => l.side === "buy")];
}

export type LineOutcome = { status: "filled" | "pending"; detail: string };
export type LineResult = { line: BasketLine; status: "filled" | "pending" | "failed"; detail: string };

/**
 * Place every line in placement order through `place` (the same path a single order takes). A line whose
 * `place` throws is recorded as failed with the error's message and the rest still go through.
 */
export function placeBasket(lines: readonly BasketLine[], place: (line: BasketLine) => LineOutcome): LineResult[] {
  return placementOrder(lines).map((line) => {
    try {
      const out = place(line);
      return { line, status: out.status, detail: out.detail };
    } catch (err) {
      return { line, status: "failed", detail: err instanceof Error && err.message ? err.message : "Could not be placed." };
    }
  });
}

/** The basket after placing: failed lines stay (in their original order), placed ones leave. */
export function remainingAfter(lines: readonly BasketLine[], results: readonly LineResult[]): BasketLine[] {
  const failed = new Set(results.filter((r) => r.status === "failed").map((r) => r.line.id));
  return lines.filter((l) => failed.has(l.id));
}

/** A fresh id and timestamp for a new line. */
export function basketLineStamp(now: number = Date.now()): Pick<BasketLine, "id" | "addedAt"> {
  return { id: `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`, addedAt: new Date(now).toISOString() };
}

/** Add a line (refused past the cap). */
export function addLine(lines: readonly BasketLine[], line: BasketLine): BasketLine[] {
  if (lines.length >= BASKET_MAX_LINES) throw new Error(`The basket holds up to ${BASKET_MAX_LINES} trades. Place or remove some first.`);
  return [...lines, line];
}

export type SavedBasket = SavedBasketData<BasketLine>;
/** What's saved per scope (and with a signed-in account): the basket, the saved baskets, when either last changed. */
export type BasketDoc = BasketDocData<BasketLine>;

export const emptyBasketDoc = (): BasketDoc => ({ v: 2, updatedAt: 0, lines: [], saved: [] });

const moodOf = (m: unknown): Mood | undefined => (typeof m === "string" && (MOODS as readonly string[]).includes(m) ? (m as Mood) : undefined);

function asLines(lines: readonly BasketDocData["lines"][number][]): BasketLine[] {
  return lines.map(({ mood, ...rest }) => {
    const line: BasketLine = { ...rest };
    const m = moodOf(mood);
    if (m) line.mood = m;
    if (rest.plan) line.plan = rest.plan as TradePlan;
    return line;
  });
}

/** Any stored / synced basket record (or the first version's plain array) as a BasketDoc; never throws. */
export function toBasketDoc(data: unknown): BasketDoc {
  const doc = cleanBasketDoc(data);
  if (!doc) return emptyBasketDoc();
  return { v: 2, updatedAt: doc.updatedAt, lines: asLines(doc.lines), saved: doc.saved.map((sb) => ({ ...sb, lines: asLines(sb.lines) })) };
}

export function parseBasketDoc(raw: string | null | undefined): BasketDoc {
  if (!raw) return emptyBasketDoc();
  try {
    return toBasketDoc(JSON.parse(raw) as unknown);
  } catch {
    return emptyBasketDoc();
  }
}

/** Read a saved basket's lines; anything malformed is dropped line by line (never throws). */
export function parseBasket(raw: string | null | undefined): BasketLine[] {
  return parseBasketDoc(raw).lines;
}

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function loadBasketDoc(storage: KV | null | undefined, scope: string): BasketDoc {
  try {
    return parseBasketDoc(storage?.getItem(basketKey(scope)));
  } catch {
    return emptyBasketDoc();
  }
}

/**
 * Store a scope's record. A signed-out device drops an empty one; an account keeps it even when empty,
 * because its time stamp is what tells the other devices the basket was cleared.
 */
export function saveBasketDoc(storage: KV | null | undefined, scope: string, doc: BasketDoc): void {
  try {
    if (!storage) return;
    if (!doc.lines.length && !doc.saved.length && !scope.startsWith("cloud:")) storage.removeItem(basketKey(scope));
    else storage.setItem(basketKey(scope), JSON.stringify({ ...doc, lines: doc.lines.slice(0, BASKET_MAX_LINES), saved: doc.saved.slice(0, SAVED_BASKETS_MAX) }));
  } catch {
    // Storage full or blocked: the basket still works for this visit.
  }
}

export function loadBasket(storage: KV | null | undefined, scope: string): BasketLine[] {
  return loadBasketDoc(storage, scope).lines;
}

export function saveBasket(storage: KV | null | undefined, scope: string, lines: readonly BasketLine[], now: number = Date.now()): void {
  saveBasketDoc(storage, scope, { ...loadBasketDoc(storage, scope), lines: [...lines], updatedAt: now });
}

// ---- saved baskets ---------------------------------------------------------------------------

/** A line as a saved basket keeps it: no mood (that was the moment's), and a market line forgets its price. */
function templateLine(line: BasketLine, i: number, now: number): BasketLine {
  const { mood: _mood, price, ...rest } = line;
  void _mood;
  const out: BasketLine = { ...rest, id: `t${now.toString(36)}${i}` };
  if (line.kind !== "market" && price !== undefined) out.price = price;
  return out;
}

/** Save the current basket under `name` (an existing name is replaced). Throws a user-facing message when it can't. */
export function saveNamedBasket(doc: BasketDoc, rawName: string, now: number = Date.now()): BasketDoc {
  const name = cleanBasketName(rawName);
  if (!name) throw new Error("Give the basket a name.");
  if (!doc.lines.length) throw new Error("Add some trades to the basket first.");
  const entry: SavedBasket = { id: `s${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, name, savedAt: new Date(now).toISOString(), lines: doc.lines.slice(0, BASKET_MAX_LINES).map((l, i) => templateLine(l, i, now)) };
  const same = doc.saved.findIndex((sb) => sb.name.toLowerCase() === name.toLowerCase());
  if (same >= 0) {
    const saved = [...doc.saved];
    saved[same] = { ...entry, id: doc.saved[same]?.id ?? entry.id };
    return { ...doc, saved, updatedAt: now };
  }
  if (doc.saved.length >= SAVED_BASKETS_MAX) throw new Error(`You can keep up to ${SAVED_BASKETS_MAX} saved baskets. Delete one first, or save under an existing name to replace it.`);
  return { ...doc, saved: [...doc.saved, entry], updatedAt: now };
}

export type LoadMode = "replace" | "append";

/** Put a saved basket's trades in the basket (fresh ids; prices come from the live quote when placed). */
export function loadNamedBasket(doc: BasketDoc, id: string, mode: LoadMode, now: number = Date.now()): BasketDoc {
  const sb = doc.saved.find((x) => x.id === id);
  if (!sb) throw new Error("That saved basket isn't here any more.");
  const fresh = sb.lines.map((l, i) => ({ ...l, id: `${now.toString(36)}${i}${Math.random().toString(36).slice(2, 6)}`, addedAt: new Date(now).toISOString() }));
  if (mode === "append" && doc.lines.length + fresh.length > BASKET_MAX_LINES) {
    throw new Error(`That would make ${doc.lines.length + fresh.length} trades; the basket holds up to ${BASKET_MAX_LINES}. Choose Replace, or remove some first.`);
  }
  return { ...doc, lines: mode === "replace" ? fresh : [...doc.lines, ...fresh], updatedAt: now };
}

export function deleteNamedBasket(doc: BasketDoc, id: string, now: number = Date.now()): BasketDoc {
  if (!doc.saved.some((sb) => sb.id === id)) return doc;
  return { ...doc, saved: doc.saved.filter((sb) => sb.id !== id), updatedAt: now };
}

// ---- account sync ----------------------------------------------------------------------------

/** Window event fired when a scope's basket changed outside the Trade page (another device, sign-in). */
export const BASKET_EVENT = "sentia:basket";

function announce(scope: string) {
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(BASKET_EVENT, { detail: { scope } }));
  } catch {
    // ignore
  }
}

/** The account's basket record to send with a save (undefined = this device has none for the account yet), and its raw text for change checks. */
export function basketExtra(storage: KV | null | undefined, uid: string): { doc: BasketDoc | undefined; text: string } {
  try {
    const raw = storage?.getItem(basketKey(`cloud:${uid}`)) ?? null;
    if (!raw) return { doc: undefined, text: "" };
    return { doc: parseBasketDoc(raw), text: raw };
  } catch {
    return { doc: undefined, text: "" };
  }
}

/** Take the account's basket when it's newer than this device's (or this device has none). True when it changed here. */
export function applyBasketExtra(storage: KV | null | undefined, uid: string, remote: unknown): boolean {
  if (!storage || remote === undefined || remote === null) return false;
  const scope = `cloud:${uid}`;
  const incoming = toBasketDoc(remote);
  let hasLocal = false;
  try {
    hasLocal = storage.getItem(basketKey(scope)) !== null;
  } catch {
    return false;
  }
  const local = loadBasketDoc(storage, scope);
  if (hasLocal && newerBasketDoc(local, incoming) === local) return false;
  saveBasketDoc(storage, scope, incoming);
  announce(scope);
  return true;
}

/**
 * Sign-in: a basket left on this device while signed out moves into the account's (after the account's
 * own basket has been read). Lines are added after the account's, up to 10; saved baskets whose name the
 * account doesn't have are added, up to 5. What doesn't fit stays in the signed-out basket on this device.
 */
export function moveGuestBasket(storage: KV | null | undefined, uid: string, now: number = Date.now()): { lines: number; saved: number } {
  const none = { lines: 0, saved: 0 };
  if (!storage) return none;
  const guest = loadBasketDoc(storage, "guest");
  if (!guest.lines.length && !guest.saved.length) return none;
  const scope = `cloud:${uid}`;
  const account = loadBasketDoc(storage, scope);
  const room = Math.max(0, BASKET_MAX_LINES - account.lines.length);
  const movedLines = guest.lines.slice(0, room);
  const names = new Set(account.saved.map((sb) => sb.name.toLowerCase()));
  const movedSaved: SavedBasket[] = [];
  const keptSaved: SavedBasket[] = [];
  for (const sb of guest.saved) {
    if (!names.has(sb.name.toLowerCase()) && account.saved.length + movedSaved.length < SAVED_BASKETS_MAX) {
      movedSaved.push(sb);
      names.add(sb.name.toLowerCase());
    } else keptSaved.push(sb);
  }
  if (!movedLines.length && !movedSaved.length) return none;
  saveBasketDoc(storage, scope, { v: 2, updatedAt: Math.max(now, account.updatedAt + 1), lines: [...account.lines, ...movedLines], saved: [...account.saved, ...movedSaved] });
  saveBasketDoc(storage, "guest", { v: 2, updatedAt: now, lines: guest.lines.slice(room), saved: keptSaved });
  announce(scope);
  announce("guest");
  return { lines: movedLines.length, saved: movedSaved.length };
}
