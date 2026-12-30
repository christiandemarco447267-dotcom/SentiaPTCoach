"use client";

import { CalendarCheck } from "lucide-react";
import { REMINDER_SLOTS, slotLabel } from "@/lib/check-in";
import { reminderHelp } from "@/lib/check-in-reminder";
import { useCheckInReminder } from "./check-in-reminder-toggle";
import { Panel } from "./ui";

/**
 * Settings → Notifications → "Daily check-in reminder": an optional push on market days (no weekends
 * or market holidays) at a time after the close. Off by default, per device, any signed-in plan.
 * Same state as the Home card's "Remind me" switch.
 */
export function CheckInReminderSettings() {
  const { on, slot, busy, msg, availability, apply, pickSlot } = useCheckInReminder();
  const blocked = !on && availability !== "ok";

  return (
    <Panel className="stack gap-md">
      <div className="row between gap-md">
        <span className="stack" style={{ gap: 2, minWidth: 0 }}>
          <span className="row gap-sm" id="check-in-reminder" style={{ scrollMarginTop: 80 }}>
            <CalendarCheck size={18} /> <strong>Daily check-in reminder</strong>
            {busy ? (
              <span className="small dim" role="status">
                Saving…
              </span>
            ) : null}
          </span>
          <span className="small muted">
            A notification after the market closes asking how your day went, so your plan streak doesn&apos;t slip. Market days only (no weekends or market holidays). Off unless you turn it on, and only on this device. Also on Home → Daily check-in → Remind me.
          </span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Daily check-in reminder"
          className="switch"
          data-testid="check-in-reminder-switch"
          disabled={busy || blocked}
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
          disabled={busy || blocked}
          onChange={(e) => pickSlot(e.target.value)}
        >
          {REMINDER_SLOTS.map((s) => (
            <option key={s} value={s}>
              {slotLabel(s)}
            </option>
          ))}
        </select>
        <span className="dim">arrives within about 10 minutes</span>
      </label>
      {blocked ? <span className="small dim">{reminderHelp(availability)}</span> : null}
      {msg ? (
        <span className={msg.tone === "ok" ? "form-ok small" : "form-error small"} role="status">
          {msg.text}
        </span>
      ) : null}
    </Panel>
  );
}
