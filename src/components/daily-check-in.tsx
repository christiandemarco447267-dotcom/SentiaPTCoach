"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CalendarCheck, Check, Flame, X } from "lucide-react";
import { useApp } from "@/lib/store";
import {
  bestPlanStreak,
  CHECK_IN_NOTE_MAX,
  checkInPrompt,
  checkInReflection,
  checkInsOf,
  checkInTarget,
  nextMarketDate,
  planStreak,
} from "@/lib/check-in";
import { refreshReminderIfDue } from "@/lib/check-in-reminder";
import { CheckInReminderToggle } from "./check-in-reminder-toggle";

// A clock that changes once a minute (so the card rolls over at midnight ET without impure renders).
const MINUTE = 60_000;
function subscribeMinute(cb: () => void) {
  const id = window.setInterval(cb, 15_000);
  return () => window.clearInterval(id);
}
const minuteNow = () => Math.floor(Date.now() / MINUTE) * MINUTE;
const serverNow = () => 0;

function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
}

/** Home: one templated question after each market day + the plan streak. No AI calls. */
export function DailyCheckIn() {
  const { state, actions } = useApp();
  const now = useSyncExternalStore(subscribeMinute, minuteNow, serverNow);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const shown = Boolean(state) && now > 0;
  const scrolled = useRef(false);
  // Opened from the reminder notification (/app/?checkin=1): bring the card into view once it's drawn
  // (the card renders nothing until the workspace has loaded, so wait for that).
  useEffect(() => {
    if (!shown || scrolled.current || typeof window === "undefined" || !new URLSearchParams(window.location.search).has("checkin")) return;
    scrolled.current = true;
    const id = window.setTimeout(() => ref.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
    return () => window.clearTimeout(id);
  }, [shown]);
  // Keeps this device's reminder registration fresh (at most once a week; nothing when it's off).
  useEffect(() => {
    void refreshReminderIfDue();
  }, []);

  const view = useMemo(() => {
    if (!state || !now) return null;
    const list = checkInsOf(state);
    const target = checkInTarget(state, now);
    return {
      target,
      prompt: checkInPrompt(state, target),
      streak: planStreak(list, now),
      best: bestPlanStreak(list),
    };
  }, [state, now]);

  if (!state || !view) return null;
  const { target, prompt, streak, best } = view;
  const done = target.done;
  const asking = !done || editing;

  const save = (followed: boolean) => {
    setError("");
    try {
      actions.checkIn({ date: target.date, followed, note: note.trim() || undefined });
      setEditing(false);
      setJustSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save your check-in.");
    }
  };

  const streakPill = (
    <span className={`pill pill-compact ${streak > 0 ? "pill-primary" : ""}`} data-testid="plan-streak" title="Market days in a row you checked in and stuck to your plan. Weekends and market holidays don't count against it.">
      <Flame size={14} aria-hidden="true" /> {streak}-day plan streak
    </span>
  );

  return (
    <div className="panel stack gap-md check-in-card" ref={ref} id="daily-check-in" data-testid="daily-check-in" style={{ scrollMarginTop: 80 }}>
      <div className="row between wrap gap-sm">
        <strong className="row gap-sm">
          <CalendarCheck size={18} /> Daily check-in
        </strong>
        {streakPill}
      </div>

      {asking ? (
        <div className="stack gap-sm">
          {!target.today ? <span className="small muted">Market&apos;s closed today. Catch up on {dayLabel(target.date)}:</span> : null}
          <span style={{ fontSize: "1.1rem", fontWeight: 600 }} data-testid="check-in-question">
            {prompt.question}
          </span>
          {prompt.context.map((line) => (
            <span key={line} className="small muted">
              {line}
            </span>
          ))}
          <input
            className="input"
            name="check-in-note"
            aria-label="Optional note"
            placeholder="Optional note (what went well, what you'd change)"
            maxLength={CHECK_IN_NOTE_MAX}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="row wrap gap-sm">
            <button type="button" className="btn btn-primary" onClick={() => save(true)} data-testid="check-in-yes">
              <Check size={16} /> Yes, stuck to it
            </button>
            <button type="button" className="btn" onClick={() => save(false)} data-testid="check-in-no">
              <X size={16} /> No, I drifted
            </button>
            {editing ? (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
                Cancel
              </button>
            ) : null}
          </div>
          {error ? (
            <span className="form-error small" role="alert">
              {error}
            </span>
          ) : null}
        </div>
      ) : (
        <div className="stack gap-sm" data-testid="check-in-done">
          <span className="row gap-sm">
            <span className={done.followed ? "gain" : "loss"} aria-hidden="true">
              {done.followed ? <Check size={18} /> : <X size={18} />}
            </span>
            <span>
              Checked in for {target.today ? "today" : dayLabel(done.date)}: {done.followed ? "stuck to your plan." : "drifted from your plan."}
            </span>
          </span>
          {done.note ? <span className="small muted">&ldquo;{done.note}&rdquo;</span> : null}
          <span className={justSaved ? "form-ok small" : "small muted"} role="status" data-testid="check-in-reflection">
            {checkInReflection(done.followed, streak)}
          </span>
          <span className="small dim">
            {target.today ? `Next check-in: ${dayLabel(nextMarketDate(target.date))}, after the close.` : `Next check-in: ${dayLabel(nextMarketDate(target.date))}.`}
            {best > streak ? ` Best streak: ${best} days.` : ""}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: "fit-content" }}
            onClick={() => {
              setNote(done.note ?? "");
              setEditing(true);
              setJustSaved(false);
            }}
          >
            Change answer
          </button>
        </div>
      )}
      <CheckInReminderToggle />
    </div>
  );
}
