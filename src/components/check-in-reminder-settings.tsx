"use client";

import { useState, useSyncExternalStore } from "react";
import { CalendarCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { DEFAULT_REMINDER_SLOT, isReminderSlot, REMINDER_SLOTS, slotLabel, type ReminderSlot } from "@/lib/check-in";
import { disableReminder, enableReminder, localReminder } from "@/lib/check-in-reminder";
import { iosNeedsHomeScreen } from "@/lib/notify";
import { backgroundPushConfigured } from "@/lib/push";
import { Panel } from "./ui";

const noop = () => () => undefined;

/**
 * Settings → "Daily check-in reminder": an optional push on market days (no weekends or market
 * holidays) at a time after the close. Off by default, per device, any signed-in plan.
 */
export function CheckInReminderSettings() {
  const { signedIn, provider } = useAuth();
  const supported = useSyncExternalStore(noop, backgroundPushConfigured, () => false);
  const iosHint = useSyncExternalStore(noop, iosNeedsHomeScreen, () => false);
  const initial = useSyncExternalStore(noop, () => localReminder()?.slot ?? null, () => null);
  const [override, setOverride] = useState<{ on: boolean; slot: ReminderSlot } | null>(null);
  const on = override ? override.on : initial !== null;
  const slot: ReminderSlot = override?.slot ?? initial ?? DEFAULT_REMINDER_SLOT;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const account = signedIn && provider === "sentia";

  const apply = async (nextOn: boolean, nextSlot: ReminderSlot) => {
    setBusy(true);
    setMsg(null);
    try {
      if (nextOn) {
        await enableReminder(nextSlot);
        setMsg({ tone: "ok", text: `Reminder on: market days around ${slotLabel(nextSlot)}. No reminders on weekends or market holidays.` });
      } else {
        await disableReminder();
        setMsg({ tone: "ok", text: "Daily reminder is off on this device." });
      }
      setOverride({ on: nextOn, slot: nextSlot });
    } catch (err) {
      const raw = err instanceof Error ? err.message : "";
      setMsg({
        tone: "error",
        text: /push service|registration failed|not supported|AbortError/i.test(raw)
          ? "This browser can't receive reminders. Try Chrome, Edge, Firefox or Safari; on iPhone, add Sentia to your Home Screen first."
          : raw || "Couldn't change the reminder.",
      });
    } finally {
      setBusy(false);
    }
  };

  const disabledReason = !supported
    ? iosHint
      ? "On iPhone and iPad, add Sentia to your Home Screen (Share → Add to Home Screen) and open it from there to get reminders."
      : "This browser can't receive reminders."
    : !account && !on
      ? "Sign in to turn on the daily reminder."
      : null;

  return (
    <Panel className="stack gap-md" >
      <div className="row between gap-md">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm" id="check-in-reminder" style={{ scrollMarginTop: 80 }}>
            <CalendarCheck size={18} /> <strong>Daily check-in reminder</strong>
          </span>
          <span className="small muted">
            A notification after the market closes asking how your day went, so your plan streak doesn&apos;t slip. Market days only (no weekends or market holidays). Off unless you turn it on, and only on this device.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Daily check-in reminder"
          className="switch"
          data-testid="check-in-reminder-switch"
          disabled={busy || (!on && disabledReason !== null)}
          onClick={() => void apply(!on, slot)}
        />
      </div>
      <label className="row gap-sm wrap small">
        <span>Time</span>
        <select
          className="input"
          style={{ width: "auto" }}
          name="check-in-reminder-time"
          aria-label="Reminder time"
          value={slot}
          disabled={busy || (!on && disabledReason !== null)}
          onChange={(e) => {
            const next = e.target.value;
            if (!isReminderSlot(next)) return;
            if (on) void apply(true, next);
            else setOverride({ on: false, slot: next });
          }}
        >
          {REMINDER_SLOTS.map((s) => (
            <option key={s} value={s}>
              {slotLabel(s)}
            </option>
          ))}
        </select>
        <span className="dim">arrives within about 10 minutes</span>
      </label>
      {disabledReason && !on ? <span className="small dim">{disabledReason}</span> : null}
      {msg ? (
        <span className={msg.tone === "ok" ? "form-ok small" : "form-error small"} role="status">
          {msg.text}
        </span>
      ) : null}
    </Panel>
  );
}
