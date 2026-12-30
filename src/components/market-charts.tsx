"use client";

// Small, accessible inline-SVG charts for the Markets page (Dec 29, 2026). No chart library: plain SVG
// and CSS, so nothing new is loaded and the CSP stays as it is. Every chart has a text title, a legend with
// the values written out, and no motion when the system asks for reduced motion.
import type { Slice } from "@/lib/market-breakdown";
import { formatPercent } from "@/lib/format";

/** One decimal; a value that rounds to 0.0 shows unsigned (never "−0.0%" / "+0.0%"). */
const fmt = (v: number) => formatPercent(v, false, 1);

/** Donut chart + legend. Values are percents of the whole. */
export function DonutChart({ id, title, slices, caption, size = 168 }: { id: string; title: string; slices: Slice[]; caption?: React.ReactNode; size?: number }) {
  const r = 15.9155; // circumference 100 → dash lengths read as percents
  const total = slices.reduce((a, s) => a + s.value, 0) || 1;
  // Each slice starts where the previous ones end (12 o'clock = offset 25).
  const starts = slices.map((_, i) => 25 - slices.slice(0, i).reduce((a, s) => a + (s.value / total) * 100, 0));
  const described = slices.map((s) => `${s.label} ${fmt(s.value)}`).join(", ");
  return (
    <figure className="mx-donut" aria-labelledby={`${id}-title`}>
      <figcaption id={`${id}-title`} className="mx-chart-title">
        {title}
      </figcaption>
      <div className="mx-donut-body">
        <svg viewBox="0 0 42 42" width={size} height={size} role="img" aria-labelledby={`${id}-title ${id}-desc`} className="mx-donut-svg">
          <desc id={`${id}-desc`}>{described}</desc>
          <circle cx="21" cy="21" r={r} fill="none" stroke="var(--border)" strokeWidth="5" />
          {slices.map((s, i) => {
            const len = (s.value / total) * 100;
            return (
              <circle
                key={s.label}
                cx="21"
                cy="21"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth="5"
                strokeDasharray={`${Math.max(0, len - 0.4)} ${100 - Math.max(0, len - 0.4)}`}
                strokeDashoffset={starts[i]}
              >
                <title>{`${s.label}: ${fmt(s.value)}`}</title>
              </circle>
            );
          })}
        </svg>
        <ul className="mx-legend">
          {slices.map((s) => (
            <li key={s.label}>
              <span className="mx-swatch" style={{ background: s.color }} aria-hidden="true" />
              <span className="grow">{s.label}</span>
              <strong>{fmt(s.value)}</strong>
            </li>
          ))}
        </ul>
      </div>
      {caption ? <div className="small dim mx-caption">{caption}</div> : null}
    </figure>
  );
}

export type Bar = { label: string; sub?: string; value: number | null; note?: string };

/** Horizontal bars around a zero line (gains right, losses left), each value written next to its bar. */
export function ReturnBars({ id, title, bars, caption }: { id: string; title: string; bars: Bar[]; caption?: React.ReactNode }) {
  const max = Math.max(1, ...bars.map((b) => Math.abs(b.value ?? 0)));
  return (
    <figure className="mx-bars" aria-labelledby={`${id}-title`}>
      <figcaption id={`${id}-title`} className="mx-chart-title">
        {title}
      </figcaption>
      <ul className="mx-bar-list">
        {bars.map((b) => {
          const v = b.value;
          const w = v === null ? 0 : (Math.abs(v) / max) * 50;
          return (
            <li key={b.label} className="mx-bar-row">
              <span className="mx-bar-label">
                <strong>{b.label}</strong>
                {b.sub ? <span className="small dim"> {b.sub}</span> : null}
              </span>
              <span className="mx-bar-track" aria-hidden="true">
                <span className="mx-bar-zero" />
                {v !== null ? <span className={`mx-bar ${v >= 0 ? "mx-bar-gain" : "mx-bar-loss"}`} style={v >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} /> : null}
              </span>
              <span className={`mx-bar-value ${v === null ? "dim" : v >= 0 ? "gain" : "loss"}`}>{v === null ? "—" : formatPercent(v, true, 1)}</span>
            </li>
          );
        })}
      </ul>
      {caption ? <div className="small dim mx-caption">{caption}</div> : null}
    </figure>
  );
}
