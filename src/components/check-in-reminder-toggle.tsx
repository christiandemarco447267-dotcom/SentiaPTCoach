"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Bell, BellOff, BellRing } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { DEFAULT_REMINDER_SLOT, isReminderSlot, REMINDER_SLOTS, slotLabel, type ReminderSlot } from "@/lib/check-in";
import {
  disableReminder,
  enableReminder,
  reminderAvailability,
  reminderHelp,
  reminderSlotSnapshot,
  reminderSummary,
  subscribeReminder,
} from "@/lib/check-in-reminder";
import { iosNeedsHomeScreen, notificationSupport, type NotifySupport } from "@/lib/notify";
import { backgroundPushConfigured } from "@/lib/push";

const noop = () => () => undefined;

/** Plain message for an error thrown while turning the reminder on or off. */
export function reminderErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  return /push service|registration failed|not supported|AbortError/i.test(raw) && !/didn't answer/.test(raw)
    ? "This browser can't receive reminders. Try Chrome, Edge, Firefox or Safari; on iPhone, add Sentia to your Home Screen first."
    : raw || "Couldn't change the reminder.";
}

/**
 * The shared on/off + time state for this device's check-in reminder (Home card and Settings show
 * the same thing). Every change ends in `busy=false` (the lib calls time out after 12 s).
 */
export function useCheckInReminder() {
  const { signedIn, provider } = useAuth();
  const supported = useSyncExternalStore(noop, backgroundPushConfigured, () => false);
  const iosHint = useSyncExternalStore(noop, iosNeedsHomeScreen, () => false);
  const basePermission = useSyncExternalStore(noop, notificationSupport, () => "unsupported" as NotifySupport);
  const current = useSyncExternalStore(subscribeReminder, reminderSlotSnapshot, () => null);
  const [pickedSlot, setPickedSlot] = useState<ReminderSlot | null>(null);
  const [permission, setPermission] = useState<NotifySupport | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const on = current !== null;
  const slot: ReminderSlot = current ?? pickedSlot ?? DEFAULT_REMINDER_SLOT;
  const availability = reminderAvailability({
    supported,
    iosHomeScreen: iosHint,
    permission: permission ?? basePermission,
    signedIn: signedIn && provider === "sentia",
  });

  const apply = async (nextOn: boolean, nextSlot: ReminderSlot) => {
    setBusy(true);
    setMsg(null);
    try {
      if (nextOn) {
        await enableReminder(nextSlot);
        setMsg({ tone: "ok", text: `Reminder on: weekdays around ${slotLabel(nextSlot)}. None on weekends or market holidays.` });
      } else {
        await disableReminder();
        setMsg({ tone: "ok", text: "Daily reminder is off on this device." });
      }
      setPickedSlot(nextSlot);
    } catch (err) {
      setPermission(notificationSupport());
      setMsg({ tone: "error", text: reminderErrorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const pickSlot = (next: string) => {
    if (!isReminderSlot(next)) return;
    if (on) void apply(true, next);
    else setPickedSlot(next);
  };

  return { on, slot, busy, msg, availability, apply, pickSlot };
}

/**
 * Daily check-in card: "Remind me" bell switch with its time (Dec 29, 2026). Where pushes can't
 * arrive (iPhone Safari outside the Home Screen app, unsupported browser, notifications blocked,
 * signed out) it shows one plain sentence instead of a switch that can't work.
 */
export function CheckInReminderToggle() {
  const { on, slot, busy, msg, availability, apply, pickSlot } = useCheckInReminder();
  const [changing, setChanging] = useState(false);
  const usable = on || availability === "ok";

  if (!usable) {
    return (
      <div className="check-in-remind row gap-sm" data-testid="check-in-remind-help">
        <BellOff size={16} aria-hidden="true" className="dim" style={{ flex: "none" }} />
        <span className="small muted">
          {reminderHelp(availability)}{" "}
          {availability === "signed-out" ? (
            <Link href="/app/settings#check-in-reminder" className="link-btn">
              Settings
            </Link>
          ) : null}
        </span>
      </div>
    );
  }

  return (
    <div className="check-in-remind stack gap-sm" data-testid="check-in-remind">
      <div className="row between gap-md">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm">
            {on ? <BellRing size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
            <span>Remind me</span>
            {busy ? (
              <span className="small dim" role="status" data-testid="check-in-remind-saving">
                Saving…
              </span>
            ) : null}
          </span>
          <span className="small muted" data-testid="check-in-remind-time">
            {reminderSummary(slot)} ·{" "}
            <button
              type="button"
              className="link-btn check-in-remind-change"
              aria-expanded={changing}
              aria-controls="check-in-remind-picker"
              onClick={() => setChanging((v) => !v)}
              disabled={busy}
            >
              Change
            </button>
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Remind me to check in"
          className="switch"
          data-testid="check-in-remind-switch"
          disabled={busy}
          onClick={() => void apply(!on, slot)}
        />
      </div>
      {changing ? (
        <label className="row gap-sm wrap small" id="check-in-remind-picker">
          <span>Time</span>
          <select
            className="input"
            style={{ width: "auto" }}
            name="check-in-remind-time"
            aria-label="Reminder time"
            value={slot}
            disabled={busy}
            onChange={(e) => {
              pickSlot(e.target.value);
              setChanging(false);
            }}
          >
            {REMINDER_SLOTS.map((s) => (
              <option key={s} value={s}>
                {slotLabel(s)}
              </option>
            ))}
          </select>
          <span className="dim">market days only</span>
        </label>
      ) : null}
      {msg ? (
        <span className={msg.tone === "ok" ? "form-ok small" : "form-error small"} role="status" data-testid="check-in-remind-msg">
          {msg.text}
        </span>
      ) : null}
    </div>
  );
}
