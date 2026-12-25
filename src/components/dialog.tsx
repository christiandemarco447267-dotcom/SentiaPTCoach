"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * Accessible modal: focus moves in on open (and back on close), Escape and a click
 * on the backdrop call onClose, and Tab stays inside the dialog.
 * Rendered into <body> (portal): a dialog opened from inside a frosted panel would otherwise be
 * positioned and clipped by that panel (backdrop-filter makes it the box for position: fixed).
 */
export function Dialog({
  open,
  onClose,
  labelledBy,
  describedBy,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const returnTo = document.activeElement as HTMLElement | null;
    const first =
      ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current?.querySelector<HTMLElement>("input, textarea, select, button");
    (first ?? ref.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !ref.current) return;
      // Elements taken out of the Tab order (tabindex="-1", e.g. the unchecked options of a radio group) don't count.
      const items = ref.current.querySelectorAll<HTMLElement>(
        "a[href]:not([tabindex='-1']), button:not([disabled]):not([tabindex='-1']), input:not([disabled]):not([tabindex='-1']), textarea:not([tabindex='-1']), select:not([tabindex='-1']), [tabindex='0']",
      );
      const a = items[0];
      const z = items[items.length - 1];
      if (!a || !z) return; // nothing focusable
      if (e.shiftKey && document.activeElement === a) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      returnTo?.focus?.();
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} className={`modal stack gap-md ${className ?? ""}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy} tabIndex={-1}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
