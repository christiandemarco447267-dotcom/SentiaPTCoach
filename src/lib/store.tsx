"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useDeferredValue,
  useRef,
  useState,
  useSyncExternalStore,
  startTransition,
} from "react";
import { demoSnapshot } from "./market";
import { apiConfigured, probeSentiaCoachApi, usingSentiaCoachApi } from "./api-config";
import { track } from "./analytics";
import { reportError, setErrorReportAccount } from "./error-report";
import { commitState, keepUnchanged, runIsolated, setFeatureErrorReporter, TRADING_SECTIONS } from "./state-commit";
import { feedChangeNotice, type Feed } from "./feed-notice";
import { fetchLiveQuotes, loadQuoteCache, MAX_LIVE_SYMBOLS, saveQuoteCache, snapshotFromShared, type LiveSnapshot, type PrimaryStatus, type WorkerMarketState } from "./live-quotes";
import {
  claimPollerLease,
  createQuoteWatchers,
  mergeTopUp,
  createSequenceGuard,
  MAX_REQUEST_SYMBOLS,
  QUOTE_CHANNEL,
  releasePollerLease,
  requestSymbols,
  topUpSymbols,
  uncoveredSymbols,
} from "./quote-feed";
import { snapshotFeed } from "./benchmark";
import * as alertOps from "./alerts";
import * as orderOps from "./orders";
import * as runOps from "./past-runs";
import { starterPricesFromQuotes, type StarterPrices } from "./account-size";
import { applyStarterTrim20, dismissTrimCard, STARTER_TRIM_TOAST } from "./starter-trim";
import * as tradeEditOps from "./trade-edit";
import { realisticCosts, realisticSettingsPatch } from "./realistic";
import { ACCOUNT_REFRESH_EVENT } from "./pull-refresh";
import { replayOps } from "./replay-ops";
import type { ReplayTradeInput } from "./time-machine";
import * as stressOps from "./stress-test";
import { awardBadges, trackDips } from "./dip-watch";
import { showSystemNotification } from "./notify";
import { assetPath } from "./asset";
import { celebrate } from "./celebrate";
import { formatCurrency, formatNumber, formatPercent } from "./format";
import { processMarketTick, type TickResult } from "./market-tick";
import { portfolioSymbols, summarizePortfolio, type PortfolioSummary } from "./portfolio";
import * as mutations from "./storage";
import type { NewsCheck } from "./news";
import type { ScoreDay } from "./discipline-days";
import { createInitialState, LEGACY_STORAGE_KEYS, parseStoredState, readSavedState, recoverSavedState, serializeState, STORAGE_KEY } from "./storage";
import {
  AppStateSchema,
  type AppState,
  type MarketSnapshot,
  type MarketStatus,
  type Mood,
  type PriceAlert,
  type Quote,
  type ReplayResult,
  type Settings,
  type TradePlan,
  type WeeklyReport,
} from "./types";
import { createDebouncedSaver, isRemoteNewer, type DebouncedSaver } from "./cloud-sync";
import { isValidSymbol, normalizeSymbol } from "./validation";
import { browserHistoryStorage, clearCoachHistory } from "./coach-history";
import { basketExtra, moveGuestBasket } from "./basket";
import {
  ACCOUNT_POLL_MS,
  ACCOUNT_RETRY_MS,
  ACCOUNT_SAVE_DEBOUNCE_MS,
  adoptRevision,
  applyExtras,
  applyExtrasBasket,
  clearPendingIfSaved,
  decideInitialState,
  fetchAccountState,
  pendingKey,
  pollAccountState,
  RemoteNewerError,
  resetRevision,
  saveAccountState,
  sameContent,
  saveBackup,
  writePending,
} from "./account-sync";
import { AccountError, currentToken, getSessionSnapshot, isNetworkError } from "./sentia-accounts";
import { flushOutbox, markLogged, queueNewRecords, queueReset, queueRestore } from "./trade-log";
import { createToastQueue, type Toast } from "./toast-queue";

// ---- Market config ---------------------------------------------------------

// How often quotes auto-refresh (ms). The Sentia API caches ~15s during market hours.
const MARKET_REFRESH_MS = 15_000;
// The polling tab renews its lease every poll; a tab that stops (hidden, closed) loses it after this.
const POLLER_LEASE_MS = 2 * MARKET_REFRESH_MS + 5_000;
// Set on the static export build so we skip the (non-existent) /api route.
const IS_STATIC_EXPORT = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";

// ---- Module store (single source of truth, survives re-renders) ----------
//
// Two storage modes share one in-memory store:
//  - guest: local-first demo, persisted to localStorage on this device only.
//  - cloud: a signed-in account with a debounced autosave on every change:
//      sentia   → the Sentia Worker (account-sync.ts), with revision checks, a device copy of
//                 unsaved changes, offline retry, and a periodic check for other devices' saves.

export type CloudBackend = "sentia";
export type StorageMode = { kind: "guest" } | { kind: "cloud"; uid: string; backend?: CloudBackend };
export type SyncStatus = "local" | "loading" | "saving" | "saved" | "offline" | "error";
export type SyncState = { mode: StorageMode["kind"] | null; status: SyncStatus; error?: string };

let mode: StorageMode | null = null;
let generation = 0;
let current: AppState | null = null;
let sync: SyncState = { mode: null, status: "local" };
let saver: DebouncedSaver<AppState> | null = null;
// Set when the cloud copy exists but can't be read, so autosave never overwrites it.
let cloudWritesBlocked = false;
let storageListenerInstalled = false;
// Sentia-account sync state (see activateSentia).
let sentiaTimers: ReturnType<typeof setTimeout>[] = [];
let sentiaCleanup: (() => void)[] = [];
let carriedGuest = false;
let exiting = false;
const listeners = new Set<() => void>();

// What the screen draws from: the workspace and its sync status, as one snapshot per change.
// A change the visitor made (a trade, an edit, reset, import) or one that clears the workspace
// (sign-out, switching accounts) is "urgent" and is drawn at once. Background changes (the first
// load, a price tick recording a snapshot, sync status, an account copy arriving) are drawn in an
// interruptible background render, so a phone never sits in one long blocking task for them.
export type StoreView = { state: AppState | null; sync: SyncState; rev: number; urgentRev: number };
let rev = 0;
let urgentRev = 0;
let urgentNext = false;
const SERVER_VIEW: StoreView = { state: null, sync: { mode: null, status: "local" }, rev: 0, urgentRev: 0 };
let view: StoreView = SERVER_VIEW;

/** The next emit is something the visitor just did: draw it at once. */
function markUrgent() {
  urgentNext = true;
}

function emit() {
  rev += 1;
  if (urgentNext || current === null) urgentRev = rev;
  urgentNext = false;
  view = { state: current, sync, rev, urgentRev };
  for (const listener of listeners) listener();
}

function getView(): StoreView {
  // A change written without an emit (one always follows) is still picked up, as a background one.
  if (view.state !== current || view.sync !== sync) {
    rev += 1;
    if (current === null) urgentRev = rev;
    view = { state: current, sync, rev, urgentRev };
  }
  return view;
}

function getServerView(): StoreView {
  return SERVER_VIEW;
}

/**
 * Which snapshot to draw: the live one when the newest change is urgent or the background copy
 * is older than the newest urgent change (never step back to older data), else the background one.
 */
export function pickView(live: StoreView, deferred: StoreView): StoreView {
  if (live.rev === live.urgentRev || deferred.rev < live.urgentRev) return live;
  return deferred;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}


// ---- Toasts (order fills, price alerts) ------------------------------------

export type { Toast, ToastTone } from "./toast-queue";
/** Also show this toast as a system (phone) notification when the user turned that on. */
type ToastNotify = { tag: string; url?: string };

const TOAST_TTL_MS = 9_000;
const MAX_TOASTS = 4;
const NO_TOASTS: Toast[] = [];
// Held while a dialog is open (see toast-queue.ts and ToastHost); emit() re-renders the host.
const toastQueue = createToastQueue({ ttlMs: TOAST_TTL_MS, max: MAX_TOASTS, onChange: () => emit() });

function getToastsSnapshot(): Toast[] {
  return toastQueue.list();
}
function getServerToastsSnapshot(): Toast[] {
  return NO_TOASTS;
}

export function dismissToast(id: number) {
  toastQueue.dismiss(id);
}

/** A dialog opened (true) or every dialog closed (false): hold toasts back instead of covering it. */
export function holdToasts(on: boolean) {
  toastQueue.hold(on);
}

function pushToast(toast: Omit<Toast, "id">, notify?: ToastNotify) {
  toastQueue.push(toast);
  // Price alerts and order fills are mirrored to a system notification (via the
  // service worker) when the user switched that on in Settings and granted permission.
  if (notify && current?.settings.alertNotifications) {
    void showSystemNotification({ title: toast.title, body: toast.body, tag: notify.tag, url: notify.url });
  }
}

// ---- Celebrations -----------------------------------------------------------

/** Confetti + haptics (per settings) with a matching toast. */
export function celebrateNow(title: string, body: string, fx?: Toast["fx"]) {
  if (!current) return;
  pushToast({ title, body, tone: "gain", ...(fx ? { fx } : {}) });
  celebrate(current.settings);
}

/** A profitable close of a position that was linked to a thesis deserves a moment. */
function celebrateThesisWins(prev: AppState, next: AppState) {
  if (next.transactions === prev.transactions) return;
  const seen = new Set(prev.transactions.map((t) => t.id));
  for (const tx of next.transactions) {
    if (seen.has(tx.id) || tx.type !== "sell" || !tx.thesisId || !((tx.realizedGain ?? 0) > 0)) continue;
    const thesis = next.theses.find((t) => t.id === tx.thesisId);
    celebrateNow("Thesis paid off", `${tx.symbol} closed for a ${formatCurrency(tx.realizedGain ?? 0)} gain${thesis ? ` — “${thesis.title}”` : ""}.`);
    break;
  }
}

function alertText(alert: PriceAlert): string {
  return `${alert.symbol} ${alert.direction === "above" ? "rose above" : "fell below"} ${formatCurrency(alert.price)}`;
}

function announceTick(result: TickResult) {
  for (const fill of result.fills) {
    const { order } = fill;
    const what = `${orderOps.orderLabel(order)} · ${formatNumber(order.shares)} ${order.symbol}`;
    const notify = { tag: `order-${order.id}`, url: assetPath("/app/trade/") };
    if (fill.kind === "filled") {
      pushToast({ title: "Order filled", body: `${what} filled at ${formatCurrency(fill.price)}.`, tone: "gain" }, notify);
    } else {
      pushToast({ title: "Order rejected", body: `${what}: ${fill.reason}`, tone: "loss" }, notify);
    }
  }
  for (const { alert, price } of result.alerts) {
    pushToast(
      { title: "Price alert", body: `${alertText(alert)} (now ${formatCurrency(price)}).`, tone: "info" },
      { tag: `alert-${alert.id}`, url: assetPath(`/app/trade/?symbol=${encodeURIComponent(alert.symbol)}`) },
    );
  }
}

/** Toast + confetti for a newly recorded badge. */
export function announceBadge(id: string) {
  // The challenge catalogue loads on demand (rare), so pages don't carry it up front.
  void import("./challenges").then(({ challengeForBadge }) => {
    const def = challengeForBadge(id);
    if (!def) return;
    celebrateNow(`Badge earned: ${def.badge}`, `${def.title}. See it on the Challenges page.`, "badge");
  });
}

// One feature's failing side effect is reported (once) and skipped; it never blocks trading or saving (F28).
setFeatureErrorReporter((feature, error) => reportError("error", new Error(`Feature "${feature}" failed and was skipped: ${error instanceof Error ? error.message : String(error)}`)));

/** A state that passes the account's rules (limits, shapes), or null. Untouched sections keep their identity (F27). */
function validState(next: AppState): AppState | null {
  const parsed = AppStateSchema.safeParse(next);
  return parsed.success ? keepUnchanged(current, next, parsed.data) : null;
}

/** Run the fill engine, alerts and snapshotting against the newest quotes. */
function applyMarketTick(quotes: Quote[], session?: WorkerMarketState) {
  if (!current || quotes.length === 0) return;
  const now = Date.now();
  // Each step is validated on its own, so one that would break a limit never cancels the others.
  const result = processMarketTick(current, quotes, now, { session, validate: validState });
  // "Hold through a dip" challenge tracking rides on the same price update, isolated so a problem
  // there never holds back fills, alerts or the saved portfolio (F28).
  const dips = runIsolated("dip-watch", () => trackDips(result.state, quotes, now), { state: result.state, earned: false });
  const withDips = dips.state === result.state ? result.state : (validState(dips.state) ?? result.state);
  // Dec 29, 2026: the once-per-account 20% starter VTI decision, on the first real prices (isolated).
  let trimmed = false;
  let next = withDips;
  if (!withDips.achievements.starterTrim20 && sync.status !== "loading") {
    const trim = runIsolated("starter-trim", () => applyStarterTrim20(withDips, quotes), { state: withDips, outcome: null });
    const checked = trim.state === withDips ? null : validState(trim.state);
    if (checked) {
      next = checked;
      trimmed = trim.outcome === "trimmed" && checked.transactions.length > withDips.transactions.length;
    }
  }
  if (next === current) return;
  const prev = current;
  setCurrent(next);
  if (trimmed) pushToast({ title: "Starter rebalanced", body: STARTER_TRIM_TOAST, tone: "gain" });
  if (result.changed) runIsolated("order-alert-toasts", () => announceTick(result), undefined);
  if (dips.earned && withDips !== result.state) runIsolated("badges", () => announceBadge("hold-dip"), undefined);
  runIsolated("celebrations", () => celebrateThesisWins(prev, next), undefined);
}


function setSync(next: Omit<SyncState, "mode">) {
  sync = { mode: mode?.kind ?? null, ...next };
  emit();
}

/**
 * True while the device's saved guest data couldn't be read and couldn't be backed up either:
 * nothing is written over it, so the only copy is never destroyed (F09).
 */
let guestWritesBlocked = false;
let localSaveWarned = false;

function persistLocal(state: AppState) {
  if (guestWritesBlocked) return;
  try {
    localStorage.setItem(STORAGE_KEY, serializeState(state));
    localSaveWarned = false;
  } catch {
    // Storage may be unavailable (private mode / quota). State still works in-memory; say so once (F09).
    if (!localSaveWarned) {
      localSaveWarned = true;
      pushToast({
        title: "Changes aren't being saved on this device",
        body: "This browser didn't let Sentia save (storage full or blocked). Your changes stay until you close this tab. Free up space, or sign in to save to your account.",
        tone: "loss",
      });
    }
  }
}

function persist(state: AppState) {
  if (mode?.kind === "cloud") {
    if (cloudWritesBlocked) return;
    // Keep this account's latest change on the device until the cloud has it (offline, tab closed).
    if (mode.backend === "sentia") {
      writePending(accountStorage(), mode.uid, state);
      // Each new trade / order change / setup also goes to the account's trade log (trade-log.ts).
      // Isolated: the whole-account save below still runs if the log can't take this change (F28).
      const uid = mode.uid;
      runIsolated("trade-log", () => queueNewRecords(accountStorage(), uid, state), undefined);
    }
    saver?.schedule(state);
    return;
  }
  persistLocal(state);
}

/** A deliberate replacement of a signed-in account (reset all data, import): tell its trade log first. */
function noteReset(next: AppState, reason: "reset" | "import" | "resize"): AppState {
  if (mode?.kind === "cloud" && mode.backend === "sentia") queueReset(accountStorage(), mode.uid, next, reason);
  return next;
}

function setCurrent(next: AppState) {
  current = next;
  try {
    persist(next);
  } finally {
    // The screen always shows the accepted change, even if saving it hit a problem (F28).
    emit();
  }
}

function readStoredRaw(): string | null {
  // Reading storage can throw (e.g. cookies/site data blocked); readSavedState treats that as "no saved data".
  let store: Storage | null = null;
  try {
    store = localStorage;
  } catch {
    store = null;
  }
  return readSavedState(store);
}

/**
 * Load the guest workspace. Saved data this version can't read (corrupt, or
 * written by a newer Sentia in another tab) is copied to a backup key before the
 * fresh demo replaces it, so it is never silently destroyed.
 */
function loadGuestState(raw: string | null): AppState {
  let store: Storage | null = null;
  try {
    store = localStorage;
  } catch {
    store = null;
  }
  const { state, outcome } = recoverSavedState(raw, store);
  // Without a backup the unreadable data stays where it is and this session doesn't write over it.
  guestWritesBlocked = outcome === "blocked";
  if (outcome !== "backed-up" && outcome !== "blocked") return state;
  const backedUp = outcome === "backed-up";
  pushToast(
    backedUp
      ? { title: "Saved data couldn't be read", body: "Sentia started a fresh demo workspace. Your previous data was kept as a backup on this device.", tone: "loss" }
      : {
          title: "Saved data couldn't be read",
          body: "This device has no room to back it up, so Sentia left it untouched and won't save changes made now. Free up storage space and reload.",
          tone: "loss",
        },
  );
  return state;
}

/** Starter funds are bought at this device's last real prices when it has them (Dec 29, 2026). */
function starterPricesFromCache(): StarterPrices {
  try {
    return starterPricesFromQuotes(loadQuoteCache()?.quotes ?? []);
  } catch {
    return {};
  }
}

function installStorageListener() {
  if (storageListenerInstalled) return;
  storageListenerInstalled = true;
  // Cross-tab sync for guest mode (signed-in accounts sync through the Sentia API instead).
  window.addEventListener("storage", (event) => {
    if (mode?.kind === "guest" && event.key === STORAGE_KEY) {
      // A cleared key (another tab reset storage) starts fresh; unreadable data is backed up, not wiped.
      current = event.newValue === null ? createInitialState() : loadGuestState(event.newValue);
      emit();
    }
  });
}

function teardownCloud() {
  saver?.cancel();
  saver = null;
  cloudWritesBlocked = false;
  for (const t of sentiaTimers) clearTimeout(t);
  sentiaTimers = [];
  for (const fn of sentiaCleanup) fn();
  sentiaCleanup = [];
  carriedGuest = false;
}

function sameMode(a: StorageMode | null, b: StorageMode): boolean {
  if (!a || a.kind !== b.kind) return false;
  return a.kind === "guest" || (b.kind === "cloud" && a.uid === b.uid && (a.backend ?? "sentia") === (b.backend ?? "sentia"));
}

/** Where a Sentia account's device copy lives: localStorage with "Remember me", else this tab only. */
function accountStorage(): Storage | null {
  try {
    return getSessionSnapshot().session?.remember ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function browserLocal(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function online(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** Run `fn` once when the device is back online (cleaned up on mode change). */
function whenOnline(gen: number, fn: () => void) {
  const handler = () => {
    window.removeEventListener("online", handler);
    if (gen === generation) fn();
  };
  window.addEventListener("online", handler);
  sentiaCleanup.push(() => window.removeEventListener("online", handler));
}

/**
 * A Sentia (Worker) account: load the saved progress (merging this device's guest workspace or
 * unsaved changes, newest wins, the other copy backed up), then autosave every change.
 */
function activateSentia(uid: string, gen: number) {
  const store = accountStorage();
  let lastSaved: AppState | null = null;
  let retryAttempt = 0;
  /** 30 s, 60 s, 2 min … capped at 10 min (reset by a successful save). */
  const nextRetryDelay = () => Math.min(ACCOUNT_RETRY_MS * 2 ** retryAttempt++, 10 * 60_000);
  saver = createDebouncedSaver<AppState>(
    async (state) => {
      await flushOutbox(uid, currentToken(), store, { keepalive: exiting });
      await saveAccountState(state, uid, currentToken(), browserLocal(), { keepalive: exiting });
      lastSaved = state;
    },
    ACCOUNT_SAVE_DEBOUNCE_MS,
    {
      onStart: () => gen === generation && setSync({ status: online() ? "saving" : "offline" }),
      onSuccess: () => {
        if (gen !== generation) return;
        retryAttempt = 0;
        if (lastSaved) clearPendingIfSaved(store, uid, lastSaved);
        if (carriedGuest) {
          // The demo workspace now lives in the account: take it off the device so signing out
          // later doesn't leave the account's data behind as "guest" data.
          carriedGuest = false;
          try {
            localStorage.removeItem(STORAGE_KEY);
            for (const key of LEGACY_STORAGE_KEYS) localStorage.removeItem(key);
          } catch {
            // ignore
          }
        }
        if (!saver?.pending()) setSync({ status: "saved" });
      },
      onError: (error) => {
        if (gen !== generation) return;
        if (error instanceof RemoteNewerError) {
          current = error.remote;
          try {
            store?.removeItem(pendingKey(uid));
          } catch {
            // ignore
          }
          setSync({ status: "saved" });
          if (error.reason === "merged") {
            pushToast({ title: "All your trades are here", body: "Trades saved from another device were added to this one.", tone: "info" });
          } else if (error.reason === "protected") {
            pushToast({ title: "Your saved account was kept", body: "This device had a different copy, so your account is shown instead. That copy is kept as a backup in Settings.", tone: "info" });
          } else {
            pushToast({ title: "Updated from another device", body: "Newer progress was saved on another device, so it's shown here. This device's copy is kept as a backup in Settings.", tone: "info" });
          }
          // The order basket has its own newest-wins rule: a basket change made here that rode on the
          // losing copy is sent again with the account's copy (the server keeps whichever basket is newer).
          if (basketExtra(browserLocal(), uid).doc && current && !cloudWritesBlocked) saver?.schedule(current);
          return;
        }
        const retry = () => {
          if (gen === generation && current && !cloudWritesBlocked && !saver?.pending()) {
            saver?.schedule(current);
            void saver?.flush();
          }
        };
        if (isNetworkError(error) || !online()) {
          setSync({ status: "offline" });
          // Back online, or the service is reachable again while the phone stayed online (F08):
          // whichever comes first. The timer backs off so a long outage doesn't drain the battery.
          whenOnline(gen, retry);
          sentiaTimers.push(setTimeout(retry, nextRetryDelay()));
          return;
        }
        if (error instanceof AccountError && error.status === 401) {
          setSync({ status: "error", error: "You've been signed out, so changes aren't being saved to your account. Sign in again; your latest changes are kept on this device." });
          return;
        }
        setSync({ status: "error", error: error instanceof Error ? error.message : "Couldn't save to your account. We'll try again shortly." });
        // A save the server will refuse again as it is (too large, invalid) isn't re-sent on a timer;
        // the next change tries again (F08). Others retry with a growing delay.
        // 422 (Dec 25, 2026): an edited trade's price failed the server's check; editing it again fixes it.
        if (error instanceof AccountError && (error.status === 413 || error.status === 400 || error.status === 422)) return;
        sentiaTimers.push(setTimeout(retry, nextRetryDelay()));
      },
    },
  );

  const startPolling = () => {
    const check = () => {
      if (gen !== generation || saver?.pending() || cloudWritesBlocked || !online() || document.visibilityState !== "visible") return;
      void pollAccountState(uid, currentToken())
        .then((remote) => {
          if (gen !== generation || !remote?.state || saver?.pending()) return;
          // The order basket follows its own newest-wins rule, whichever portfolio copy is kept (Dec 28, 2026).
          applyExtrasBasket(remote.payload, uid, browserLocal());
          if (isRemoteNewer(remote.state, current)) {
            adoptRevision(uid, remote.revision, remote.logAt);
            applyExtras(remote.payload, uid, browserLocal());
            current = remote.state;
            emit();
          } else if (sameContent(remote.state, current)) {
            // Only the coach conversation changed on another device (it isn't part of the portfolio's
            // time stamp): take the newer chat and the save number, keep the portfolio (F10).
            adoptRevision(uid, remote.revision, remote.logAt);
            applyExtras(remote.payload, uid, browserLocal());
            emit();
          }
        })
        .catch(() => undefined);
    };
    const interval = setInterval(check, ACCOUNT_POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    // Pull to refresh (Dec 28, 2026) asks for the account copy right away.
    window.addEventListener(ACCOUNT_REFRESH_EVENT, check);
    sentiaCleanup.push(() => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(ACCOUNT_REFRESH_EVENT, check);
    });
  };

  resetRevision(uid);
  fetchAccountState(uid, currentToken())
    .then((remote) => {
      if (gen !== generation) return;
      if (remote.unreadable) {
        cloudWritesBlocked = true;
        current = createInitialState();
        setSync({ status: "error", error: "Your saved progress was written by a newer version of Sentia, so changes here won't be saved. Reload the page to update." });
        return;
      }
      applyExtras(remote.payload, uid, browserLocal());
      // A basket left on this device while signed out joins the account's basket (Dec 28, 2026).
      const movedBasket = moveGuestBasket(browserLocal(), uid);
      // What the account already holds is already in its trade log.
      markLogged(store, uid, remote.state);
      const guestRaw = readStoredRaw();
      const decision = decideInitialState({
        cloud: remote.state,
        pending: readPendingState(store, uid),
        guest: guestRaw ? parseStoredState(guestRaw) : null,
        fresh: createInitialState,
      });
      current = decision.state;
      carriedGuest = decision.carriedGuest;
      if (decision.backup) {
        void saveBackup(decision.backup, uid, currentToken(), decision.source === "guest" ? "replaced-by-device" : "older-copy", browserLocal()).catch(() => undefined);
      }
      if (decision.source === "guest" && remote.state) {
        pushToast({ title: "Your latest progress is saved to your account", body: "This device had newer practice progress, so it's now your account's. The previous account copy is kept as a backup in Settings.", tone: "info" });
      }
      if (decision.push && current) {
        writePending(store, uid, current);
        queueNewRecords(store, uid, current);
        setSync({ status: "saving" });
        saver?.schedule(current);
        void saver?.flush();
      } else {
        setSync({ status: "saved" });
      }
      if (movedBasket.lines || movedBasket.saved) {
        const what = [movedBasket.lines ? `${movedBasket.lines} ${movedBasket.lines === 1 ? "trade" : "trades"}` : "", movedBasket.saved ? `${movedBasket.saved} saved ${movedBasket.saved === 1 ? "basket" : "baskets"}` : ""].filter(Boolean).join(" and ");
        pushToast({ title: "Basket moved to your account", body: `${what} from this device ${movedBasket.lines + movedBasket.saved === 1 ? "is" : "are"} now in your account's basket, on every device you sign in to.`, tone: "info" });
        if (!decision.push && current) {
          saver?.schedule(current);
          void saver?.flush();
        }
      }
      startPolling();
    })
    .catch((error: unknown) => {
      if (gen !== generation) return;
      if (isNetworkError(error) || !online()) {
        // Offline start: carry on from this account's device copy if there is one; sync when back.
        const pending = readPendingState(store, uid);
        if (pending) {
          current = pending;
          setSync({ status: "offline" });
        } else {
          setSync({ status: "error", error: "You're offline, so your account can't load yet. It will load automatically when you're back online." });
        }
        whenOnline(gen, () => activate({ kind: "cloud", uid, backend: "sentia" }, true));
        return;
      }
      setSync({ status: "error", error: error instanceof Error ? error.message : "Couldn't load your account." });
    });
}

function readPendingState(store: Storage | null, uid: string): AppState | null {
  try {
    const raw = store?.getItem(pendingKey(uid));
    return raw ? parseStoredState(raw) : null;
  } catch {
    return null;
  }
}

/** Switch the store to guest (localStorage) or a signed-in Sentia account (the Sentia API). */
function activate(next: StorageMode, force = false) {
  if (!force && sameMode(mode, next)) return;
  teardownCloud();
  generation += 1;
  const gen = generation;
  mode = next;
  setErrorReportAccount(next.kind === "cloud" ? next.uid : null);

  if (next.kind === "guest") {
    current = loadGuestState(readStoredRaw());
    persistLocal(current); // normalize/migrate on disk (under the new key)
    installStorageListener();
    setSync({ status: "local" });
    return;
  }

  const { uid } = next;
  current = null;
  setSync({ status: "loading" });
  activateSentia(uid, gen);
}

/** Retry loading the signed-in account after an error. */
export function retryCloudLoad() {
  if (mode) activate(mode, true);
}

/** Write any pending cloud change now (call before sign-out). `onExit` uses a keepalive request so it survives the page closing. */
export async function flushCloudSave(opts: { onExit?: boolean } = {}): Promise<void> {
  exiting = Boolean(opts.onExit);
  try {
    await saver?.flush();
  } finally {
    exiting = false;
  }
}

/** True while a change hasn't reached the signed-in account yet (offline, saving, or failed). */
export function hasUnsavedAccountChanges(): boolean {
  if (mode?.kind !== "cloud") return false;
  return Boolean(saver?.pending()) || sync.status === "offline" || sync.status === "error";
}

/**
 * Before asking "sign out anyway?": first try to save a change that is only waiting on the
 * autosave delay, so a normal online sign-out right after a change doesn't warn about lost data.
 * Resolves true when something still hasn't reached the account (offline, failed, or slow).
 */
export async function unsavedAfterFlush(timeoutMs = 5000): Promise<boolean> {
  if (!hasUnsavedAccountChanges()) return false;
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    try {
      await Promise.race([flushCloudSave(), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
    } catch {
      // fall through to the check below
    }
  }
  return hasUnsavedAccountChanges();
}

/** Ask for a save of the current state (e.g. after the coach conversation, which lives outside AppState, changed). */
export function requestAccountSave(): void {
  if (mode?.kind === "cloud" && mode.backend === "sentia" && current && !cloudWritesBlocked) saver?.schedule(current);
}

/**
 * Swap in the account's backup copy (Sentia accounts). The copy shown now becomes the backup,
 * so the swap can be undone the same way.
 */
export async function restoreAccountBackup(backup: AppState): Promise<void> {
  if (mode?.kind !== "cloud" || mode.backend !== "sentia" || !current) throw new Error("Sign in to restore a backup.");
  await saveBackup(current, mode.uid, currentToken(), "swapped-out", browserLocal());
  const next = { ...backup, updatedAt: new Date().toISOString() };
  // A deliberate switch: the server accepts this copy as it is, without merging back later trades (F54).
  queueRestore(accountStorage(), mode.uid, next, next.updatedAt);
  markUrgent();
  setCurrent(next);
}

/** Drop the in-memory account (after sign-out) so nothing leaks to the next session. */
export function deactivateStore() {
  teardownCloud();
  generation += 1;
  mode = null;
  current = null;
  sync = { mode: null, status: "local" };
  emit();
}

/**
 * Apply a mutation. Throws (without persisting) if the mutation rejects the
 * action, and validates the result against the schema so a bug can never
 * persist out-of-range/corrupt state (which would otherwise wipe data on reload).
 */
function mutate(fn: (state: AppState) => AppState, owns?: readonly string[]) {
  if (!current) throw new Error("Store not ready yet.");
  const next = fn(current);
  // `owns`: the sections this action is about. A feature section it doesn't own that fails its
  // check is kept as it was instead of cancelling the action (F28); see state-commit.ts.
  const result = commitState(current, next, (s) => AppStateSchema.safeParse(s), owns);
  if (!result.ok) {
    throw new Error("That action was canceled because it would exceed allowed limits.");
  }
  if (result.dropped.length) reportError("error", new Error(`Kept sections unchanged during an action: ${result.dropped.join(", ")}`));
  const prev = current;
  markUrgent();
  setCurrent(result.state);
  runIsolated("celebrations", () => celebrateThesisWins(prev, result.state), undefined);
}

/**
 * Replace the current run on purpose (Dec 25, 2026: choose / change the starting account size). Same
 * checks as any change; the account's trade log is told first (noteReset) so the new run is accepted
 * as the account's copy and trades of the old run are never merged back into it.
 */
function replaceRun(fn: (state: AppState) => AppState) {
  if (!current) throw new Error("Store not ready yet.");
  const next = fn(current);
  if (next === current) return;
  const result = commitState(current, next, (s) => AppStateSchema.safeParse(s));
  if (!result.ok) throw new Error("That change was canceled because it would exceed allowed limits.");
  const accepted = noteReset(result.state, "resize");
  markUrgent();
  setCurrent(accepted);
}

/**
 * F38: apply recent stock splits to positions held on their date (at most every 12 hours per
 * device), so a split-adjusted price never reads as a loss. Loaded on demand (splits.ts).
 */
async function checkSplits(): Promise<void> {
  if (!current?.holdings.length || !apiConfigured()) return;
  const splits = await import("./splits");
  if (!splits.splitCheckDue()) return;
  const events = await splits.fetchSplits(current.holdings.map((h) => h.symbol));
  if (!events) return;
  splits.markSplitCheck();
  if (!current || (mode?.kind === "cloud" && cloudWritesBlocked)) return;
  const result = splits.applySplitEvents(current, events);
  if (!result.applied.length) return;
  const parsed = AppStateSchema.safeParse(result.state);
  if (!parsed.success) return;
  setCurrent(parsed.data);
  for (const e of result.applied) {
    pushToast({ title: `${e.symbol} split ${e.label}`, body: "Your shares and cost per share were adjusted. Your total cost didn't change.", tone: "info" });
  }
}

/** Advance the Time Machine; records the result and celebrates beating SPY at the end. */
function stepReplay(by: number | "end"): ReplayResult | null {
  let finished: ReplayResult | null = null;
  mutate((s) => {
    const r = replayOps().stepReplay(s, by);
    finished = r.finished;
    return r.state;
  });
  const done = finished as ReplayResult | null;
  if (done) track("time_machine_finished");
  if (done && done.returnPct > done.spyReturnPct) {
    celebrateNow("You beat the S&P 500", `Replay return ${formatPercent(done.returnPct, false, 1)} vs SPY ${formatPercent(done.spyReturnPct, false, 1)}.`);
  }
  return done;
}

// ---- Market -------------------------------------------------------------

export type MarketState = {
  status: MarketStatus | "loading" | "error";
  quotes: Quote[];
  updatedAt?: string;
  error?: string;
  /** Where prices come from: real quotes ("live", which includes delayed ones) or simulated ("demo"). */
  feed?: Feed;
  /** Why the feed is demo: no live service configured, or the configured one is unreachable. */
  demoReason?: "not-configured" | "unreachable";
  /** Exchange session reported by the live service. */
  session?: WorkerMarketState;
  /** Symbols the live service couldn't price (shown without a price, never with a simulated one). */
  missing?: string[];
  /**
   * True while the screen shows last-known real prices (saved on this device, or the last live answer
   * when a refresh failed). They are labelled delayed, and orders, alerts and snapshots wait for live prices.
   */
  cached?: boolean;
  /** How the price service's main source did for the newest answer (F25; see feedHealth). */
  primary?: PrimaryStatus;
};

// Newest live answer this session, kept so a failed refresh shows it (labelled delayed) instead of demo prices.
let lastLive: { snapshot: LiveSnapshot; at: number } | null = null;
// Request numbers for this tab's quote requests: a slower, older reply never replaces a newer one.
const quoteSeq = createSequenceGuard();
// One tab polls the price service and shares each answer (see quote-feed.ts).
const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let quoteChannel: BroadcastChannel | null = null;
// The newest answer another tab shared, and which symbols it asked for.
let lastShared: { snapshot: LiveSnapshot; covered: Set<string>; at: number } | null = null;
// Set when the built-in API's /health check fails: stop showing saved prices and use demo ones.
let apiProbeFailed = false;
/** A failed refresh keeps showing the last live prices this long before falling back further. */
const LAST_LIVE_GRACE_MS = 10 * 60_000;

function cachedMarket(snapshot: LiveSnapshot): MarketState {
  return {
    status: snapshot.marketState === "open" ? "open" : "closed",
    quotes: snapshot.quotes.map((q) => (q.source === "live" ? { ...q, source: "delayed" as const } : q)),
    updatedAt: snapshot.asOf,
    feed: "live",
    session: snapshot.marketState,
    cached: true,
  };
}

// What the user last saw, so a change of price source can be announced (module-level: survives re-renders).
let lastFeed: { feed: Feed; quotes: Quote[] } | null = null;

function announceFeed(next: MarketState) {
  if (!current || !next.feed) return;
  const prev = lastFeed
    ? { feed: lastFeed.feed, quotes: lastFeed.quotes }
    : (() => {
        // First load this session: compare against the newest saved snapshot, if any.
        const last = current.snapshots[current.snapshots.length - 1];
        return last ? { feed: snapshotFeed(last), total: last.value } : null;
      })();
  const notice = feedChangeNotice(current, prev, { feed: next.feed, quotes: next.quotes, reason: next.demoReason });
  lastFeed = { feed: next.feed, quotes: next.quotes };
  if (notice) pushToast(notice);
}

// ---- Context ------------------------------------------------------------

export type AppApi = {
  ready: boolean;
  state: AppState | null;
  summary: PortfolioSummary | null;
  market: MarketState;
  quotes: Quote[];
  /** Where the paper account lives (guest = this device; cloud = the signed-in account) and save status. */
  sync: SyncState;
  tourOpen: boolean;
  openTour: () => void;
  closeTour: () => void;
  profileSetupOpen: boolean;
  openProfileSetup: () => void;
  closeProfileSetup: () => void;
  refreshMarket: () => void;
  /**
   * Ask for a quote for a ticker that isn't held, watched or on an order yet (the one typed on Trade).
   * Returns the function that stops asking.
   */
  watchQuote: (symbol: string) => () => void;
  /** Same for several tickers at once (a list a screen shows). Returns the function that stops asking. */
  watchQuotes: (symbols: readonly string[]) => () => void;
  /** In-app notifications for order fills and price alerts. */
  toasts: Toast[];
  dismissToast: (id: number) => void;
  /** Which data scope is active: "guest" (this device) or "cloud:<uid>". Used to keep per-account local data, such as coach chat history, apart. */
  storageScope: string;
  actions: {
    buy: (input: TradeInput) => void;
    sell: (input: TradeInput) => void;
    placeOrder: (input: orderOps.OrderInput) => void;
    cancelOrder: (id: string) => void;
    /** Change an open order's shares, price or type (limit/stop). Throws a readable error when the change isn't allowed. */
    editOrder: (id: string, edit: orderOps.OrderEdit) => void;
    /** Correct a filled buy/sell (shares, fill price) and recompute everything after it. Throws a readable error when not allowed. */
    editTrade: (txId: string, input: tradeEditOps.TradeEditInput, dayRange: tradeEditOps.DayRange | null) => void;
    clearClosedOrders: () => void;
    toggleWatch: (symbol: string) => void;
    addAlert: (input: alertOps.AlertInput) => void;
    removeAlert: (id: string) => void;
    deposit: (amount: number, note?: string) => void;
    withdraw: (amount: number, note?: string) => void;
    addThesis: (input: { symbol: string; title: string; rationale: string; risks?: string; conviction?: number }) => void;
    updateThesis: (id: string, patch: { title?: string; rationale?: string; risks?: string; conviction?: number }) => void;
    removeThesis: (id: string) => void;
    linkHoldingToThesis: (holdingId: string, thesisId: string | undefined) => void;
    setProfileName: (name: string) => void;
    saveProfile: (input: mutations.ProfileInput) => void;
    completeOnboarding: () => void;
    reset: () => void;
    importJson: (raw: string) => void;
    exportJson: () => string;
    // v4
    updateSettings: (patch: Partial<Settings>) => void;
    /** v8: realistic-mode switch and amounts; throws (plain reason) while in a friend league. */
    updateRealistic: (patch: Partial<Pick<Settings, "realisticMode" | "commission" | "slippagePct">>) => void;
    recordDisciplineMilestone: (milestone: number) => void;
    /** Dec 29, 2026: save today's Discipline Score snapshot (achievements.scoreDays). */
    recordScoreDay: (day: ScoreDay) => void;
    /** Dec 29, 2026: set (50–100) or clear (null) the Discipline Score goal. */
    setScoreGoal: (goal: number | null) => void;
    /** Dec 29, 2026: record a Compare Coach quiz answer (streak in achievements.compareQuiz). */
    recordCompareQuiz: (correct: boolean) => void;
    /** Dec 29, 2026: keep an answer to the "Is this your plan, or the news?" prompt (achievements.newsChecks). */
    recordNewsCheck: (entry: NewsCheck) => void;
    /** Dec 29, 2026: turn the news prompt off (true) or back on (false). */
    setNewsNudgeOff: (off: boolean) => void;
    /** Hide the sample starter portfolio banner (keep the sample). */
    dismissStarter: () => void;
    /** Dec 29, 2026: hide the "VTI is X% … Trim to 20%?" card for good. */
    dismissTrimCard: () => void;
    /** Hide the one-time "Realistic mode is on" tip on the Trade page for good. */
    dismissRealisticTip: () => void;
    /** Dec 28, 2026: save the daily check-in for a market date (throws a plain reason for a bad date). */
    checkIn: (input: { date: string; followed: boolean; note?: string }) => void;
    /** Replace the sample starter portfolio with cash only. */
    startFresh: (cash?: number) => void;
    /** Sign-up: start the untouched demo account at the size the user picked (no-op once they've traded). */
    chooseStartingSize: (size: number) => void;
    /** Settings: keep the current run as a past run and start a new one at `size`. */
    changeAccountSize: (size: number, options?: runOps.ChangeSizeOptions) => void;
    setStressTest: (thesisId: string, input: stressOps.StressTestInput) => void;
    clearStressTest: (thesisId: string) => void;
    startReplay: (scenarioId: string) => void;
    replayTrade: (input: ReplayTradeInput) => void;
    stepReplay: (by: number | "end") => ReplayResult | null;
    endReplay: () => void;
    rememberLeague: (code: string) => void;
    forgetLeague: (code: string) => void;
    // v5
    reviewTrade: (txId: string, input: { rating: number; lesson?: string }) => void;
    setGoals: (goals: readonly AppState["profile"]["goals"][number][]) => void;
    awardBadges: (ids: string[]) => void;
    saveReport: (report: WeeklyReport) => void;
    /** Swap a report's tip (e.g. for the AI coach's), only if the report still exists. */
    setReportTip: (week: string, tip: string, source: WeeklyReport["tipSource"]) => void;
  };
};

export type TradeInput = { symbol: string; shares: number; price: number; mood?: Mood; dayChange?: number; plan?: TradePlan };

const AppContext = createContext<AppApi | null>(null);

// Symbol priority lives in quote-feed.ts (re-exported for existing callers).
export { requestSymbols };


/**
 * `mode` null = the account check is still running (and in the prerendered HTML): nothing is
 * activated, so pages draw their header and loading placeholder until a real mode arrives.
 */
export function AppProvider({ mode: storageMode, children }: { mode: StorageMode | null; children: React.ReactNode }) {
  // Changes the visitor makes draw at once; background ones (the first load of a workspace, price
  // ticks, sync status) draw in an interruptible background render (see markUrgent / pickView).
  const liveView = useSyncExternalStore(subscribe, getView, getServerView);
  const deferredView = useDeferredValue(liveView);
  const shown = pickView(liveView, deferredView);
  const state = shown.state;
  const syncState = shown.sync;
  const toastList = useSyncExternalStore(subscribe, getToastsSnapshot, getServerToastsSnapshot);
  const [market, setMarket] = useState<MarketState>({ status: "loading", quotes: [] });
  const [manualTourOpen, setManualTourOpen] = useState(false);
  const [manualProfileOpen, setManualProfileOpen] = useState(false);
  const [extraSymbols, setExtraSymbols] = useState<string[]>([]);
  // Tickers screens asked for (reference-counted, so two screens asking for one ticker keep it).
  const [watchers] = useState(() => createQuoteWatchers((list) => setExtraSymbols(list)));
  const watchQuotes = useCallback((symbols: readonly string[]) => watchers.watch(symbols), [watchers]);
  const watchQuote = useCallback((raw: string) => watchers.watch([raw]), [watchers]);

  const modeKey = storageMode === null ? null : storageMode.kind === "cloud" ? `cloud:${storageMode.uid}` : "guest";
  const backend: CloudBackend = "sentia";
  useEffect(() => {
    if (modeKey === null) return;
    activate(modeKey === "guest" ? { kind: "guest" } : { kind: "cloud", uid: modeKey.slice("cloud:".length), backend });
  }, [modeKey, backend]);

  // Don't lose the last debounced change when the tab is hidden or closed.
  useEffect(() => {
    const flush = () => void flushCloudSave({ onExit: true });
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // First-run flow (all derived — no set-state-in-effect):
  // 1) brand-new users complete profile setup, then 2) the feature tour.
  const profileSetupOpen = manualProfileOpen || (Boolean(state) && !state?.profileSetupAt);
  const tourOpen =
    manualTourOpen || (Boolean(state) && Boolean(state?.profileSetupAt) && !state?.onboardedAt);

  // One priority list per feed (quote-feed.ts), trimmed in priority order. Keys are joined in that
  // order, so a change of what needs quoting re-runs the refresh.
  const serverKey = requestSymbols(state, MAX_REQUEST_SYMBOLS, extraSymbols).join(",");
  const liveKey = requestSymbols(state, MAX_LIVE_SYMBOLS, extraSymbols).join(",");
  const allSymbolsKey = requestSymbols(state, Number.POSITIVE_INFINITY, extraSymbols).join(",");
  const heldKey = state ? portfolioSymbols(state).sort().join(",") : "";

  // setState lives inside the promise callbacks (not synchronously in an effect),
  // which is the pattern React recommends for syncing with an external system.
  const publish = useCallback((next: MarketState) => {
    announceFeed(next);
    // A price update re-renders most of the screen: let React do it in interruptible slices
    // so taps and scrolling are never stuck behind it.
    startTransition(() => setMarket(next));
  }, [setMarket]);

  const publishLive = useCallback(
    (live: LiveSnapshot) => {
      lastLive = { snapshot: live, at: Date.now() };
      saveQuoteCache(live);
      publish({
        status: live.marketState === "open" ? "open" : "closed",
        quotes: live.quotes,
        updatedAt: live.asOf,
        feed: "live",
        session: live.marketState,
        missing: live.missing,
        ...(live.primary ? { primary: live.primary } : {}),
      });
    },
    [publish],
  );

  /**
   * The one way quotes are fetched. `poll` = the 15-second timer: with several tabs open only the
   * tab holding the poller lease asks the price service; the others use what it shares.
   */
  const refreshMarket = useCallback(
    (poll = false) => {
      const serverSymbols = serverKey ? serverKey.split(",") : [];
      const liveSymbols = liveKey ? liveKey.split(",") : [];
      const allSymbols = allSymbolsKey ? allSymbolsKey.split(",") : liveSymbols;
      const simulate = (demoReason: MarketState["demoReason"]) => {
        const snapshot = demoSnapshot(allSymbols);
        publish({ status: "demo", quotes: snapshot.quotes, updatedAt: snapshot.updatedAt, feed: "demo", demoReason });
      };

      // Real quotes through the Sentia API (the Cloudflare Worker). The API key stays
      // on the server; symbols it can't price stay unpriced rather than simulated.
      if (apiConfigured()) {
        const now = Date.now();
        const poller = claimPollerLease(browserLocal(), TAB_ID, now, POLLER_LEASE_MS);
        if (!poller && lastShared && now - lastShared.at < POLLER_LEASE_MS && uncoveredSymbols(liveSymbols, lastShared.covered).length === 0) {
          // Another tab is polling and its last answer covers everything this tab shows.
          if (!poll) publishLive(lastShared.snapshot);
          return;
        }
        // A screen just asked for a few new tickers (e.g. one typed in a ticker box): fetch only those
        // and merge them into the last answer, instead of asking for every symbol again (F14).
        const topUp = poll ? null : topUpSymbols(liveSymbols, lastLive, now, MARKET_REFRESH_MS);
        if (topUp && topUp.length > 0 && lastLive) {
          const baseAt = lastLive.at;
          fetchLiveQuotes(topUp)
            .then((add) => {
              // A newer full answer arrived meanwhile (it asked for these tickers too): keep it.
              // Top-ups don't take a request number, so they never make a full answer look stale.
              const current = lastLive;
              if (!current || current.at !== baseAt) return;
              publishLive(mergeTopUp(current.snapshot, add, topUp));
              // Keep the full answer's age, so the regular refresh isn't put off by top-ups.
              if (lastLive) lastLive = { ...lastLive, at: baseAt };
            })
            .catch(() => undefined); // the next regular refresh asks again
          return;
        }
        const seq = quoteSeq.next();
        fetchLiveQuotes(liveSymbols)
          .then((live) => {
            if (!quoteSeq.accept(seq)) return; // a newer answer already arrived
            publishLive(live);
            if (poller && quoteChannel) {
              try {
                quoteChannel.postMessage({ snapshot: live, symbols: liveSymbols, at: Date.now() });
              } catch {
                // another tab simply polls for itself
              }
            }
          })
          .catch(() => {
            if (quoteSeq.stale(seq)) return; // a newer request already answered
            // A blip shouldn't swap real prices for simulated ones: keep the last real prices
            // (labelled delayed, trading paused) while they are recent, then fall back to demo.
            if (lastLive && Date.now() - lastLive.at < LAST_LIVE_GRACE_MS) {
              const snapshot = lastLive.snapshot;
              startTransition(() => setMarket(cachedMarket(snapshot)));
              return;
            }
            simulate("unreachable");
          });
        return;
      }

      // Static export without an API: simulated prices, clearly labelled. While the built-in API
      // is still being checked (/health), show the last real prices saved on this device instead of
      // flashing demo prices first; if the check fails, fall back to demo as before.
      if (IS_STATIC_EXPORT) {
        const saved = usingSentiaCoachApi() && !apiProbeFailed ? (lastLive?.snapshot ?? loadQuoteCache()) : null;
        if (saved) {
          startTransition(() => setMarket(cachedMarket(saved)));
          return;
        }
        simulate("not-configured");
        return;
      }

      // Server builds: the app's own /api/market route (keeps any key server-side).
      const seq = quoteSeq.next();
      fetch(`/api/market?symbols=${encodeURIComponent(serverSymbols.join(","))}`, { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) throw new Error(`Market request failed (${res.status})`);
          return (await res.json()) as MarketSnapshot;
        })
        .then((snapshot) => {
          if (!quoteSeq.accept(seq)) return;
          const real = snapshot.quotes.filter((q) => q.source !== "demo");
          if (snapshot.status === "demo" || real.length === 0) {
            simulate("not-configured");
            return;
          }
          // Never mix: drop any simulated fallbacks the route added for symbols it couldn't price.
          const realSymbols = new Set(real.map((q) => q.symbol));
          publish({
            status: snapshot.status,
            quotes: real.map((q) => ({ ...q, asOf: q.asOf ?? snapshot.updatedAt })),
            updatedAt: snapshot.updatedAt,
            feed: "live",
            missing: snapshot.quotes.filter((q) => !realSymbols.has(q.symbol)).map((q) => q.symbol),
          });
        })
        .catch(() => {
          if (!quoteSeq.stale(seq)) simulate("not-configured");
        });
    },
    [serverKey, liveKey, allSymbolsKey, publish, publishLive, setMarket],
  );

  // Poll once state exists. Keyed on presence (not the state object) so ordinary
  // edits don't refetch quotes and restart the 15s timer; a new symbol to quote
  // changes refreshMarket and re-runs this effect.
  const hasState = Boolean(state);
  useEffect(() => {
    if (!hasState) return;
    refreshMarket();
    // No polling while the app is in the background; refresh as soon as it comes back.
    const id = setInterval(() => {
      if (document.visibilityState !== "hidden") refreshMarket(true);
    }, MARKET_REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshMarket();
      // A hidden tab hands polling to another visible one straight away.
      else releasePollerLease(browserLocal(), TAB_ID);
    };
    const onHide = () => releasePollerLease(browserLocal(), TAB_ID);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onHide);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onHide);
    };
  }, [hasState, refreshMarket]);

  // Answers shared by the tab that polls (one poller across tabs).
  useEffect(() => {
    if (!hasState || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(QUOTE_CHANNEL);
    quoteChannel = channel;
    channel.onmessage = (event: MessageEvent) => {
      const shared = snapshotFromShared(event.data);
      if (!shared) return;
      // Never step back: an answer older than the one on screen is ignored.
      if (lastLive && Date.parse(shared.snapshot.asOf) < Date.parse(lastLive.snapshot.asOf)) return;
      lastShared = { snapshot: shared.snapshot, covered: new Set(shared.symbols), at: Date.now() };
      quoteSeq.accept(quoteSeq.next()); // supersede any slower request of this tab still in flight
      publishLive(shared.snapshot);
    };
    return () => {
      channel.close();
      if (quoteChannel === channel) quoteChannel = null;
    };
  }, [hasState, publishLive]);

  // Stock splits for held positions (F38): checked a few seconds after the account loads.
  useEffect(() => {
    if (!hasState || !heldKey) return;
    const t = setTimeout(() => void checkSplits().catch(() => undefined), 4000);
    return () => clearTimeout(t);
  }, [hasState, heldKey]);

  // Instant prices on open: show the last real prices saved on this device (labelled delayed)
  // until the first live answer replaces them. Never runs once any answer has arrived.
  useEffect(() => {
    if (!hasState) return;
    let cancel = false;
    void Promise.resolve().then(() => {
      if (cancel) return;
      const saved = lastLive?.snapshot ?? loadQuoteCache();
      if (!saved) return;
      startTransition(() => setMarket((m) => (m.status === "loading" ? cachedMarket(saved) : m)));
    });
    return () => {
      cancel = true;
    };
  }, [hasState]);

  // The built-in host (api.sentiacoach.com) stays on demo prices until /health
  // answers. A miss does not pause orders. An explicit API URL is already configured.
  useEffect(() => {
    if (!hasState || apiConfigured()) return;
    let cancel = false;
    void probeSentiaCoachApi().then((ok) => {
      if (cancel) return;
      if (!ok) apiProbeFailed = true;
      refreshMarket();
    });
    return () => {
      cancel = true;
    };
  }, [hasState, refreshMarket]);

  // Each price update (and each state change, e.g. a newly placed order) runs the
  // fill engine, price alerts and performance snapshotting. Idempotent: reads and
  // writes the module store, so a re-run with the same quotes is a no-op.
  // While a configured live service is unreachable we show demo prices, but orders,
  // alerts and performance snapshots pause so nothing executes on simulated prices.
  // The same holds for last-known (saved) prices shown while a live answer is on its way.
  // On top of that, market-tick.ts lets orders act only on real, current prices in the regular session.
  const tickPaused = market.demoReason === "unreachable" || market.cached === true;
  useEffect(() => {
    if (!state || market.quotes.length === 0 || tickPaused) return;
    applyMarketTick(market.quotes, market.session);
  }, [state, market.quotes, market.session, tickPaused]);

  const summary = useMemo(() => (state ? summarizePortfolio(state, market.quotes) : null), [state, market.quotes]);

  // The coach chat is per storage scope; Start fresh / Reset clear the current scope's chat
  // so the coach never cites positions that no longer exist.
  // Where this workspace's own extras (coach history) live; "pending" before a mode arrives.
  const scope = modeKey ?? "pending";
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  const actions = useMemo<AppApi["actions"]>(
    () => ({
      // Trades, cash moves and orders own only the ledger: a failing feature section never cancels them (F28).
      // v8: realistic mode (when on and not paused by a league) adds its commission and market slippage.
      buy: ({ mood, dayChange, plan, ...input }) => mutate((s) => mutations.buy(s, input, "", { mood, dayChange, plan, costs: realisticCosts(s, "market") }), TRADING_SECTIONS),
      sell: ({ mood, dayChange, ...input }) => mutate((s) => mutations.sell(s, input, "", { mood, dayChange, costs: realisticCosts(s, "market") }), TRADING_SECTIONS),
      placeOrder: (input) => mutate((s) => orderOps.placeOrder(s, input), TRADING_SECTIONS),
      cancelOrder: (id) => mutate((s) => orderOps.cancelOrder(s, id), TRADING_SECTIONS),
      editOrder: (id, edit) => mutate((s) => orderOps.editOrder(s, id, edit), TRADING_SECTIONS),
      editTrade: (txId, input, dayRange) => mutate((s) => tradeEditOps.editFilledTrade(s, txId, input, dayRange), [...TRADING_SECTIONS, "snapshots", "dips", "reports"]),
      clearClosedOrders: () => mutate((s) => orderOps.clearClosedOrders(s), TRADING_SECTIONS),
      toggleWatch: (symbol) => mutate((s) => alertOps.toggleWatch(s, symbol)),
      addAlert: (input) => mutate((s) => alertOps.addAlert(s, input)),
      removeAlert: (id) => mutate((s) => alertOps.removeAlert(s, id)),
      deposit: (amount, note) => mutate((s) => mutations.deposit(s, amount, note), TRADING_SECTIONS),
      withdraw: (amount, note) => mutate((s) => mutations.withdraw(s, amount, note), TRADING_SECTIONS),
      addThesis: (input) => mutate((s) => mutations.addThesis(s, input)),
      updateThesis: (id, patch) => mutate((s) => mutations.updateThesis(s, id, patch)),
      removeThesis: (id) => mutate((s) => mutations.removeThesis(s, id)),
      linkHoldingToThesis: (holdingId, thesisId) => mutate((s) => mutations.linkHoldingToThesis(s, holdingId, thesisId)),
      setProfileName: (name) => mutate((s) => mutations.setProfileName(s, name)),
      saveProfile: (input) => mutate((s) => mutations.saveProfile(s, input)),
      completeOnboarding: () => mutate((s) => mutations.completeOnboarding(s)),
      reset: () => {
        clearCoachHistory(browserHistoryStorage(), scopeRef.current);
        markUrgent();
        const prices = starterPricesFromCache();
        setCurrent(noteReset(current ? runOps.resetWorkspace(current, prices) : mutations.createInitialState(undefined, { prices }), "reset"));
      },
      importJson: (raw) => {
        const next = noteReset(mutations.importStateJson(raw), "import");
        markUrgent();
        setCurrent(next);
      },
      exportJson: () => (current ? mutations.exportStateJson(current) : "{}"),
      updateSettings: (patch) => mutate((s) => mutations.updateSettings(s, patch)),
      updateRealistic: (patch) =>
        mutate((s) => {
          const next = mutations.updateSettings(s, realisticSettingsPatch(s, patch));
          // Turning it on yourself in Settings means you already know: the Trade page tip isn't needed.
          return patch.realisticMode === true ? mutations.dismissRealisticTip(next) : next;
        }),
      dismissRealisticTip: () => mutate((s) => mutations.dismissRealisticTip(s)),
      checkIn: (input) => mutate((s) => mutations.recordCheckIn(s, input)),
      recordDisciplineMilestone: (m) => mutate((s) => mutations.recordDisciplineMilestone(s, m)),
      recordScoreDay: (day) => mutate((s) => mutations.recordScoreDay(s, day)),
      setScoreGoal: (goal) => mutate((s) => mutations.setScoreGoal(s, goal)),
      recordCompareQuiz: (correct) => mutate((s) => mutations.recordCompareQuiz(s, correct)),
      recordNewsCheck: (entry) => mutate((s) => mutations.recordNewsCheck(s, entry)),
      setNewsNudgeOff: (off) => mutate((s) => mutations.setNewsNudgeOff(s, off)),
      dismissStarter: () => mutate((s) => mutations.dismissStarterNotice(s)),
      dismissTrimCard: () => mutate((s) => dismissTrimCard(s)),
      startFresh: (cash) => {
        clearCoachHistory(browserHistoryStorage(), scopeRef.current);
        mutate((s) => mutations.startFresh(s, cash ?? mutations.freshStartCash(s)));
      },
      chooseStartingSize: (size) => replaceRun((s) => runOps.chooseStartingSize(s, size, starterPricesFromCache())),
      changeAccountSize: (size, options) => {
        clearCoachHistory(browserHistoryStorage(), scopeRef.current);
        replaceRun((s) => runOps.changeAccountSize(s, size, { prices: starterPricesFromCache(), ...options }));
      },
      setStressTest: (thesisId, input) => mutate((s) => stressOps.setStressTest(s, thesisId, input)),
      clearStressTest: (thesisId) => mutate((s) => stressOps.clearStressTest(s, thesisId)),
      startReplay: (scenarioId) => mutate((s) => replayOps().startReplay(s, scenarioId)),
      replayTrade: (input) => mutate((s) => replayOps().replayTrade(s, input)),
      stepReplay,
      endReplay: () => mutate((s) => replayOps().endReplay(s)),
      rememberLeague: (code) => mutate((s) => mutations.rememberLeague(s, code)),
      forgetLeague: (code) => mutate((s) => mutations.forgetLeague(s, code)),
      reviewTrade: (txId, input) => mutate((s) => mutations.reviewTrade(s, txId, input)),
      setGoals: (goals) => mutate((s) => mutations.setPracticeGoals(s, goals)),
      awardBadges: (ids) => mutate((s) => awardBadges(s, ids)),
      saveReport: (report) => mutate((s) => mutations.commit({ ...s, reports: mutations.upsertReport(s.reports, report) })),
      setReportTip: (week, tip, source) =>
        mutate((s) =>
          s.reports.some((r) => r.week === week)
            ? mutations.commit({ ...s, reports: s.reports.map((r) => (r.week === week ? { ...r, tip: tip.trim().slice(0, 900), tipSource: source } : r)) })
            : s,
        ),
    }),
    [],
  );

  // One context value per real change, so a render here that changes nothing (a background
  // change still on its way) doesn't redraw every screen that reads the store.
  const value = useMemo<AppApi>(
    () => ({
      ready: Boolean(state),
      state,
      summary,
      market,
      quotes: market.quotes,
      sync: syncState,
      tourOpen,
      openTour: () => setManualTourOpen(true),
      closeTour: () => setManualTourOpen(false),
      profileSetupOpen,
      openProfileSetup: () => setManualProfileOpen(true),
      closeProfileSetup: () => setManualProfileOpen(false),
      refreshMarket: () => void refreshMarket(),
      watchQuote,
      watchQuotes,
      toasts: toastList,
      dismissToast,
      storageScope: scope,
      actions,
    }),
    [state, summary, market, syncState, tourOpen, profileSetupOpen, refreshMarket, watchQuote, watchQuotes, toastList, scope, actions, setManualTourOpen, setManualProfileOpen],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppApi {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within an AppProvider.");
  return ctx;
}

/**
 * Keep these tickers in the price refresh while the calling screen shows them (F14): the ticker typed
 * in a ticker box, or the list a screen draws. A typed ticker is asked for after a short pause in
 * typing (`delayMs`) so every keystroke doesn't start a request.
 */
export function useQuoteWatch(symbols: string | readonly string[], delayMs = 0): void {
  const { watchQuotes } = useApp();
  const list = typeof symbols === "string" ? [symbols] : symbols;
  const key = [...new Set(list.map(normalizeSymbol))].filter((s) => isValidSymbol(s)).join(",");
  useEffect(() => {
    if (!key) return;
    let stop: (() => void) | null = null;
    const start = () => {
      stop = watchQuotes(key.split(","));
    };
    if (delayMs <= 0) {
      start();
      return () => stop?.();
    }
    const t = window.setTimeout(start, delayMs);
    return () => {
      window.clearTimeout(t);
      stop?.();
    };
  }, [key, delayMs, watchQuotes]);
}
