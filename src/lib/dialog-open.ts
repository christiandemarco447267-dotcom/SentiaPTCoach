"use client";

// Is a dialog, sheet, the nav drawer or the help panel open right now? (Dec 25, 2026; toasts are held while
// one is, so they never cover its buttons on a phone.) Watches <body> for dialogs being added/removed and the
// drawer's "open" class, so no dialog component has to report itself.
import { useSyncExternalStore } from "react";

export const OPEN_DIALOG_SELECTOR = ".modal-overlay, .drawer.open, .help-panel";

export function anyDialogOpen(root: Pick<ParentNode, "querySelector"> | null = typeof document === "undefined" ? null : document): boolean {
  return Boolean(root?.querySelector(OPEN_DIALOG_SELECTOR));
}

function subscribe(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function useDialogOpen(): boolean {
  return useSyncExternalStore(subscribe, () => anyDialogOpen(), () => false);
}
