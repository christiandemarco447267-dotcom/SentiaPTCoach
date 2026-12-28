"use client";

// The Trade page's order basket and saved baskets for the current storage scope (Dec 28, 2026).
// Kept in localStorage per scope; for a signed-in account every change also asks for an account save,
// which carries the basket to the account (extras.basket) so other devices pick it up. Changes that
// arrive from the account (another device, sign-in) are announced with BASKET_EVENT and reloaded here.
import { useCallback, useEffect, useRef, useState } from "react";
import { browserHistoryStorage } from "./coach-history";
import { requestAccountSave } from "./store";
import {
  BASKET_EVENT,
  deleteNamedBasket,
  emptyBasketDoc,
  loadBasketDoc,
  loadNamedBasket,
  saveBasketDoc,
  saveNamedBasket,
  type BasketDoc,
  type BasketLine,
  type LoadMode,
} from "./basket";

export function useBasket(storageScope: string) {
  const [doc, setDoc] = useState<BasketDoc>(emptyBasketDoc);
  const [scope, setScope] = useState<string | null>(null);
  /** True after a change made here (saved and sent); false for a copy just read from storage. */
  const dirty = useRef(false);
  if (storageScope !== "pending" && scope !== storageScope) {
    // Adjust state while rendering (React's pattern for "reset when a prop changes"): load this scope's basket.
    setScope(storageScope);
    setDoc(typeof window === "undefined" ? emptyBasketDoc() : loadBasketDoc(browserHistoryStorage(), storageScope));
  }

  useEffect(() => {
    if (!scope || !dirty.current) return;
    dirty.current = false;
    saveBasketDoc(browserHistoryStorage(), scope, doc);
    if (scope.startsWith("cloud:")) requestAccountSave();
  }, [doc, scope]);

  useEffect(() => {
    if (!scope) return;
    const reload = (event: Event) => {
      const detail = (event as CustomEvent<{ scope?: string }>).detail;
      if (detail?.scope !== scope) return;
      dirty.current = false;
      setDoc(loadBasketDoc(browserHistoryStorage(), scope));
    };
    window.addEventListener(BASKET_EVENT, reload);
    return () => window.removeEventListener(BASKET_EVENT, reload);
  }, [scope]);

  const change = useCallback((fn: (cur: BasketDoc) => BasketDoc) => {
    setDoc((cur) => {
      const next = fn(cur);
      if (next === cur) return cur;
      dirty.current = true;
      return { ...next, updatedAt: Math.max(Date.now(), cur.updatedAt + 1) };
    });
  }, []);

  /** Same shape as a useState setter, for the basket lines. */
  const setLines = useCallback(
    (next: BasketLine[] | ((cur: BasketLine[]) => BasketLine[])) => change((cur) => ({ ...cur, lines: typeof next === "function" ? next(cur.lines) : next })),
    [change],
  );

  /** These run the rule check first and throw its user-facing message (nothing changes then). */
  const saveAs = (name: string) => {
    const next = saveNamedBasket(doc, name);
    change(() => next);
  };
  const loadSaved = (id: string, mode: LoadMode) => {
    const next = loadNamedBasket(doc, id, mode);
    change(() => next);
    return next.lines.length;
  };
  const deleteSaved = (id: string) => change((cur) => deleteNamedBasket(cur, id));

  return { lines: doc.lines, saved: doc.saved, setLines, saveAs, loadSaved, deleteSaved, synced: Boolean(scope?.startsWith("cloud:")) };
}
