"use client";

import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import { useApp } from "@/lib/store";
import { AVATAR_COLORS, EXPERIENCE_OPTIONS, FOCUS_OPTIONS, initialsOf, avatarInk } from "@/lib/profile";
import { assessExperience, behaviorFromState } from "@/lib/experience";
import type { ProfileInput } from "@/lib/storage";
import type { ExperienceSignal, FocusArea, Profile } from "@/lib/types";
import { LevelSummary } from "./level-summary";
import { MultiChoice } from "./multi-choice";
import { SIM_DISCLAIMER } from "@/lib/site";
import { LIMITS } from "@/lib/validation";
import { accountSizeLong, DEFAULT_ACCOUNT_SIZE, starterPositions } from "@/lib/account-size";
import { isUntouchedStart } from "@/lib/past-runs";
import { startingSizeOf } from "@/lib/storage";
import { AccountSizePicker } from "./account-size-picker";
import { trackFunnel } from "@/lib/analytics";

export function ProfileSetup() {
  const { profileSetupOpen, closeProfileSetup, state, actions } = useApp();
  const { account } = useAuth();
  if (!profileSetupOpen || !state) return null;

  return (
    <ProfileSetupDialog
      // A new account already gave its name at sign-up; don't ask for it twice.
      initialName={state.profileName || account?.name?.trim() || ""}
      signedIn={Boolean(account)}
      initialColor={state.profile.avatarColor || AVATAR_COLORS[0]}
      initialExperiences={state.profile.experiences}
      initialFocuses={state.profile.focuses}
      goals={state.profile.goals}
      behavior={behaviorFromState(state)}
      // First setup of an account nobody has traded in yet: ask how big the practice account should be.
      initialSize={!state.profileSetupAt && isUntouchedStart(state) ? (startingSizeOf(state) ?? DEFAULT_ACCOUNT_SIZE) : null}
      onSave={(input, size, finished) => {
        if (size !== null) {
          try {
            actions.chooseStartingSize(size);
          } catch {
            // keep the account as it is; the profile still saves
          }
        }
        if (!state.profileSetupAt) trackFunnel(finished ? "setup_done" : "setup_skipped");
        actions.saveProfile(input);
        closeProfileSetup();
      }}
    />
  );
}

function ProfileSetupDialog({
  initialName,
  signedIn = false,
  initialColor,
  initialExperiences,
  initialFocuses,
  goals,
  behavior,
  initialSize,
  onSave,
}: {
  initialName: string;
  signedIn?: boolean;
  initialColor: string;
  initialExperiences: readonly ExperienceSignal[];
  initialFocuses: readonly FocusArea[];
  goals: Profile["goals"];
  behavior: ReturnType<typeof behaviorFromState>;
  /** null = don't ask (setup was done before, or the account already has the user's own activity). */
  initialSize: number | null;
  /** finished: the user went through every step (false = Skip, Escape or a tap outside). */
  onSave: (input: ProfileInput, size: number | null, finished: boolean) => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(initialName);
  const [avatarColor, setAvatarColor] = useState(initialColor);
  const [experiences, setExperiences] = useState<ExperienceSignal[]>([...initialExperiences]);
  const [focuses, setFocuses] = useState<FocusArea[]>([...initialFocuses]);

  const askSize = initialSize !== null;
  const [size, setSize] = useState<number | null>(initialSize);
  // Steps: 0 name, 1 account size (new accounts only), then experience, focus, level.
  const steps = askSize ? (["name", "size", "experience", "focus", "level"] as const) : (["name", "experience", "focus", "level"] as const);
  const TOTAL = steps.length;
  const current = steps[step] ?? "name";
  const isLast = step === TOTAL - 1;
  const initials = initialsOf(name) || "?";
  const sizeBlocked = current === "size" && size === null;

  // A custom amount still being typed (invalid) keeps the size the account already has.
  const save = (finished = false) => onSave({ name, avatarColor, experiences, focuses }, askSize ? (size ?? initialSize) : null, finished);
  const assessment = assessExperience({ experiences, focuses, goals }, behavior);

  // Escape behaves like "Skip" (saves what's entered so far and closes).
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") saveRef.current(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      className="modal-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) save(false);
      }}
    >
      <div className="modal stack gap-md" role="dialog" aria-modal="true" aria-label="Set up your profile">
        <div className="row between">
          <span className="eyebrow">
            Set up your profile · {step + 1} of {TOTAL}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => save(false)} aria-label="Skip profile setup">
            Skip
          </button>
        </div>

        {current === "name" ? (
          <div className="stack gap-md">
            <div className="row gap-md" style={{ alignItems: "center" }}>
              <span className="avatar avatar-lg" style={{ background: avatarColor, color: avatarInk(avatarColor) }}>
                {initials}
              </span>
              <div className="stack" style={{ gap: 2 }}>
                <h2 style={{ fontSize: "1.4rem" }}>Create your profile</h2>
                <span className="small muted">
                  {signedIn ? "This stays private to you and is saved to your account." : "This stays private, on this device."}
                </span>
              </div>
            </div>
            <p className="sim-disclaimer" role="note">
              {SIM_DISCLAIMER}
            </p>
            <div className="field">
              <label htmlFor="setup-name">Your name</label>
              <input
                id="setup-name"
                name="name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Alex"
                maxLength={LIMITS.profileNameMax}
                autoFocus
              />
            </div>
            <div className="field">
              <label id="setup-color-label">Pick an avatar color</label>
              <div className="row gap-sm wrap" role="group" aria-labelledby="setup-color-label">
                {AVATAR_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Avatar color ${color}`}
                    aria-pressed={color === avatarColor}
                    className={clsx("swatch", color === avatarColor && "selected")}
                    style={{ background: color }}
                    onClick={() => setAvatarColor(color)}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {current === "size" ? (
          <div className="stack gap-md">
            <h2 id="setup-size-title" style={{ fontSize: "1.4rem" }}>
              How big should your practice account be?
            </h2>
            <span className="small muted">
              Pick the amount you&apos;d realistically invest, so the practice feels real. It&apos;s play money either way, and you can change it later in Settings.
            </span>
            <AccountSizePicker value={size} onChange={setSize} labelledBy="setup-size-title" />
            {size !== null ? (
              <span className="small dim" aria-live="polite">
                {starterPositions(size).length
                  ? `You'll start with ${accountSizeLong(size)}: about 35% in three sample index funds (20% VTI, 8% VXUS, 7% BND) and the rest in cash.`
                  : `You'll start with ${accountSizeLong(size)} in cash.`}
              </span>
            ) : null}
          </div>
        ) : null}

        {current === "experience" ? (
          <div className="stack gap-md">
            <h2 id="setup-exp-title" style={{ fontSize: "1.4rem" }}>
              How much investing experience do you have?
            </h2>
            <span className="small muted">Pick up to 3 that describe you. Mixed answers are fine.</span>
            <MultiChoice options={EXPERIENCE_OPTIONS} selected={experiences} onChange={setExperiences} labelledBy="setup-exp-title" />
          </div>
        ) : null}

        {current === "focus" ? (
          <div className="stack gap-md">
            <h2 id="setup-focus-title" style={{ fontSize: "1.4rem" }}>
              What do you want to focus on?
            </h2>
            <MultiChoice options={FOCUS_OPTIONS} selected={focuses} onChange={setFocuses} labelledBy="setup-focus-title" />
          </div>
        ) : null}

        {current === "level" ? (
          <div className="stack gap-md">
            <h2 id="setup-level-title" style={{ fontSize: "1.4rem" }}>
              Here&apos;s where you&apos;re starting
            </h2>
            <LevelSummary assessment={assessment} />
            <span className="small dim">
              The coach pitches its explanations at this level. It updates as you practice, and you can redo setup anytime from Settings.
            </span>
          </div>
        ) : null}

        <div className="row between" style={{ marginTop: 4 }}>
          <div className="tour-dots" aria-hidden="true">
            {Array.from({ length: TOTAL }).map((_, i) => (
              <span key={i} className={clsx("tour-dot", i === step && "active")} />
            ))}
          </div>
          <div className="row gap-sm">
            {step > 0 ? (
              <button type="button" className="btn btn-sm" onClick={() => setStep((s) => s - 1)}>
                Back
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={sizeBlocked}
              onClick={() => (isLast ? save(true) : setStep((s) => s + 1))}
            >
              {isLast ? "Finish setup" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
