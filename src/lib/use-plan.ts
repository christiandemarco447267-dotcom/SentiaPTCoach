"use client";

// usePlan(): the current plan and what it unlocks. The plan comes from the signed-in Sentia
// account (the Worker's /auth/me returns it); guests and Firebase builds are on Free.
import { useEffect, useSyncExternalStore } from "react";
import { ACCOUNT_PROVIDER } from "./account-provider";
import { purchasesAllowed } from "./billing-client";
import { FEATURES, PLANS, planAllows, planFromAccount, type FeatureId, type Plan, type PlanId } from "./plans";
import { getServerSessionSnapshot, getSessionSnapshot, startSentiaSession, subscribeSession } from "./sentia-accounts";

export type PlanApi = {
  plan: PlanId;
  info: Plan;
  loading: boolean;
  signedIn: boolean;
  /** Signed in to a Sentia account (the only kind that can hold a paid plan). */
  canSubscribe: boolean;
  /** False in the App Store / Google Play builds (no buy buttons there). */
  purchasable: boolean;
  can: (feature: FeatureId) => boolean;
  billing: { status?: string; renewsAt?: string; cancelAtPeriodEnd?: boolean; hasBilling?: boolean } | null;
};

export function usePlan(): PlanApi {
  const isSentia = ACCOUNT_PROVIDER === "sentia";
  const snap = useSyncExternalStore(subscribeSession, getSessionSnapshot, getServerSessionSnapshot);
  useEffect(() => {
    if (isSentia) startSentiaSession();
  }, [isSentia]);
  const account = isSentia ? (snap.session?.account ?? null) : null;
  const plan = planFromAccount(account);
  return {
    plan,
    info: PLANS[plan],
    loading: isSentia && snap.status === "loading",
    signedIn: Boolean(account),
    canSubscribe: Boolean(account),
    purchasable: purchasesAllowed(),
    can: (feature) => planAllows(plan, feature),
    billing: account?.billing ?? null,
  };
}

export { FEATURES };
