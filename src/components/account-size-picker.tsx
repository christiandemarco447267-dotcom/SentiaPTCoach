"use client";

import clsx from "clsx";
import { useId, useState } from "react";
import { LIMITS } from "@/lib/validation";
import { ACCOUNT_SIZE_PRESETS, accountSizeLong, accountSizeShort, parseAccountSize } from "@/lib/account-size";

/**
 * Starting account size: eight one-tap presets ($1K–$1M) plus a custom whole-dollar amount
 * ($1,000–$1,000,000). Presets are a radio group (arrow keys move, 44px tap targets); the custom
 * box reports its error inline and calls onChange(null) while it isn't valid.
 */
export function AccountSizePicker({
  value,
  onChange,
  labelledBy,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  labelledBy: string;
}) {
  const isPreset = value !== null && (ACCOUNT_SIZE_PRESETS as readonly number[]).includes(value);
  const [custom, setCustom] = useState(() => (value !== null && !isPreset ? String(value) : ""));
  const [customOn, setCustomOn] = useState(value !== null && !isPreset);
  const [error, setError] = useState("");
  const id = useId();
  const customId = `${id}-custom`;
  const errorId = `${id}-error`;

  const pick = (preset: number) => {
    setCustomOn(false);
    setError("");
    onChange(preset);
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button[role='radio']"));
    const at = buttons.findIndex((b) => b === document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
    const next = buttons[(at + step + buttons.length) % buttons.length];
    next?.focus();
    next?.click();
  };

  const typed = (raw: string) => {
    setCustom(raw);
    const parsed = parseAccountSize(raw);
    if (parsed.ok) {
      setError("");
      onChange(parsed.value);
    } else {
      setError(raw.trim() ? parsed.error : "");
      onChange(null);
    }
  };

  return (
    <div className="stack gap-sm">
      <div className="size-grid" role="radiogroup" aria-labelledby={labelledBy} onKeyDown={onKey}>
        {ACCOUNT_SIZE_PRESETS.map((preset) => {
          const on = !customOn && value === preset;
          return (
            <button
              key={preset}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={accountSizeLong(preset)}
              // Roving focus: the checked preset (or the first, when none is) is the one Tab reaches.
              tabIndex={on || (!(!customOn && isPreset) && preset === ACCOUNT_SIZE_PRESETS[0]) ? 0 : -1}
              className={clsx("chip size-chip", on && "chip-on")}
              onClick={() => pick(preset)}
            >
              {accountSizeShort(preset)}
            </button>
          );
        })}
      </div>
      <div className="field">
        <label htmlFor={customId}>Or enter your own amount</label>
        <input
          id={customId}
          className={clsx("input", customOn && "size-custom-on")}
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="e.g. 15,000"
          value={custom}
          maxLength={LIMITS.accountSizeInputMax}
          aria-invalid={error ? true : undefined}
          aria-describedby={errorId}
          onFocus={() => {
            setCustomOn(true);
            if (custom.trim()) typed(custom);
            else onChange(null);
          }}
          onChange={(e) => typed(e.target.value)}
        />
        <span id={errorId} className={clsx("small", error ? "loss" : "dim")} aria-live="polite">
          {error || "Whole dollars, from $1,000 to $1,000,000."}
        </span>
      </div>
    </div>
  );
}
