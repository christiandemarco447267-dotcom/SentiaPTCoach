import type { ExperienceSignal, FocusArea } from "./types";

/** v6: pick up to 3 that describe you. */
export const EXPERIENCE_OPTIONS: { value: ExperienceSignal; label: string; hint: string }[] = [
  { value: "new", label: "New to investing", hint: "Just getting started" },
  { value: "some", label: "Some experience", hint: "I know the basics" },
  { value: "paper", label: "Tried paper trading", hint: "I've used a demo or practice account" },
  { value: "retirement", label: "Have a retirement account", hint: "A 401(k), IRA or similar" },
  { value: "experienced", label: "Experienced", hint: "I invest regularly" },
  { value: "active", label: "Active trader", hint: "I trade often, maybe options too" },
];

export const FOCUS_OPTIONS: { value: FocusArea; label: string; hint: string }[] = [
  { value: "learn", label: "Learn the basics", hint: "Understand how investing works" },
  { value: "discipline", label: "Build discipline", hint: "Invest with a repeatable process" },
  { value: "growth", label: "Track long-term growth", hint: "Follow a portfolio over time" },
  { value: "explore", label: "Just exploring", hint: "Experiment and have fun" },
];

export const AVATAR_COLORS: [string, ...string[]] = ["#0d9488", "#2563eb", "#0ea5e9", "#7c3aed", "#e11d48", "#f59e0b"];

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  const first = parts[0] ?? "";
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  return (first.charAt(0) + (parts[parts.length - 1] ?? "").charAt(0)).toUpperCase();
}

export function experienceLabel(value: ExperienceSignal | null | undefined): string {
  return EXPERIENCE_OPTIONS.find((o) => o.value === value)?.label ?? "";
}

export function focusLabel(value: FocusArea | null | undefined): string {
  return FOCUS_OPTIONS.find((o) => o.value === value)?.label ?? "";
}

/** "Learn the basics, Build discipline" (labels of every pick, in pick order). */
export function focusLabels(values: readonly FocusArea[]): string {
  return values.map(focusLabel).filter(Boolean).join(", ");
}

/** WCAG relative luminance of a #rrggbb colour (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1] ?? "", 16);
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

export function contrastRatio(a: string, b: string): number {
  const [hi = 0, lo = 0] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const AVATAR_INK_LIGHT = "#ffffff";
const AVATAR_INK_DARK = "#0b1020";

/** Initials colour for an avatar background: white or near-black, whichever reads better (WCAG AA). */
export function avatarInk(background: string): string {
  return contrastRatio(background, AVATAR_INK_LIGHT) >= contrastRatio(background, AVATAR_INK_DARK) ? AVATAR_INK_LIGHT : AVATAR_INK_DARK;
}
