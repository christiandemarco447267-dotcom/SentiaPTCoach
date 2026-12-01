"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Crown, Lock, Sparkles } from "lucide-react";
import { FEATURES, PLANS, upgradeLabel, type FeatureId, type PlanId } from "@/lib/plans";
import { usePlan } from "@/lib/use-plan";

/** Link to the pricing page, pointing at the feature that was locked (for analytics + highlight). */
export function pricingHref(feature?: FeatureId): string {
  return feature ? `/pricing?feature=${feature}` : "/pricing";
}

/** Small gradient pill naming a plan ("Base", "Elite"). */
export function PlanPill({ plan, className }: { plan: PlanId; className?: string }) {
  if (plan === "free") return <span className={`plan-pill plan-pill-free ${className ?? ""}`}>Free</span>;
  return (
    <span className={`plan-pill plan-pill-${plan} ${className ?? ""}`}>
      {plan === "elite" ? <Crown size={12} aria-hidden="true" /> : <Sparkles size={12} aria-hidden="true" />}
      {PLANS[plan].name}
    </span>
  );
}

/** The Elite member badge (shown next to the account name and in the top bar). */
export function EliteBadge() {
  const { can } = usePlan();
  if (!can("eliteBadge")) return null;
  return (
    <span className="plan-pill plan-pill-elite elite-badge" title="Elite member">
      <Crown size={12} aria-hidden="true" /> Elite
    </span>
  );
}

/** A compact lock tag for a button or row ("🔒 Base"). */
export function LockTag({ feature }: { feature: FeatureId }) {
  const plan = FEATURES[feature].plan;
  return (
    <span className={`lock-tag lock-tag-${plan}`} aria-label={`Needs ${PLANS[plan].name}`}>
      <Lock size={11} aria-hidden="true" /> {PLANS[plan].name}
    </span>
  );
}

/** The call to action: a link to /pricing on the web; an explanation (no buy button) in the store apps. */
export function UpgradeButton({ feature, small = false }: { feature: FeatureId; small?: boolean }) {
  const { purchasable } = usePlan();
  if (!purchasable) {
    return <span className="small muted">Plans aren&apos;t sold in the app. Subscribed on the web? Sign in with that account.</span>;
  }
  return (
    <Link href={pricingHref(feature)} className={`btn btn-primary ${small ? "btn-sm" : ""}`} data-upgrade={FEATURES[feature].plan}>
      <Sparkles size={15} aria-hidden="true" /> {upgradeLabel(feature)}
    </Link>
  );
}

/** Locked state for a gated feature: what it does, which plan has it, and how to get it. */
export function UpgradeCard({ feature, title, compact = false, children }: { feature: FeatureId; title?: string; compact?: boolean; children?: ReactNode }) {
  const f = FEATURES[feature];
  return (
    <section className={`panel upgrade-card upgrade-card-${f.plan} ${compact ? "upgrade-card-compact" : ""}`} aria-label={`${f.label} is part of ${PLANS[f.plan].name}`} data-locked={feature}>
      <div className="upgrade-card-icon" aria-hidden="true">
        <Lock size={compact ? 16 : 20} />
      </div>
      <div className="stack gap-sm grow" style={{ minWidth: 0 }}>
        <div className="row gap-sm wrap">
          <strong>{title ?? f.label}</strong>
          <PlanPill plan={f.plan} />
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          {f.blurb}
        </p>
        {children}
        <div className="row gap-sm wrap upgrade-card-actions">
          <UpgradeButton feature={feature} small={compact} />
          <Link href="/pricing" className="small text-link">
            Compare plans
          </Link>
        </div>
      </div>
    </section>
  );
}

/**
 * Shows `children` when the plan includes the feature, otherwise the locked card (or `fallback`).
 * While the account is still loading, nothing is shown, so paid members never see a lock flash.
 */
export function PlanGate({ feature, children, fallback, title }: { feature: FeatureId; children: ReactNode; fallback?: ReactNode; title?: string }) {
  const { can, loading } = usePlan();
  if (loading) return null;
  if (can(feature)) return <>{children}</>;
  return <>{fallback ?? <UpgradeCard feature={feature} title={title} />}</>;
}

/** A whole page that belongs to a higher plan: its header, then the locked card with what's inside. */
export function LockedPage({ feature, title, subtitle, points }: { feature: FeatureId; title: string; subtitle: string; points: string[] }) {
  return (
    <div className="stack gap-lg animate-in">
      <header className="page-header stack gap-sm">
        <h1 className="row gap-sm wrap" style={{ margin: 0 }}>
          {title} <PlanPill plan={FEATURES[feature].plan} />
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          {subtitle}
        </p>
      </header>
      <UpgradeCard feature={feature}>
        <ul className="upgrade-points small">
          {points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </UpgradeCard>
    </div>
  );
}

/** Page-level gate: the real page for members, the locked page for everyone else. */
export function PageGate(props: { feature: FeatureId; title: string; subtitle: string; points: string[]; children: ReactNode }) {
  const { feature, children, ...rest } = props;
  return (
    <PlanGate feature={feature} fallback={<LockedPage feature={feature} {...rest} />}>
      {children}
    </PlanGate>
  );
}
